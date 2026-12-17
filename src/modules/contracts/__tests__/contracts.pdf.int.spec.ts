import { randomUUID } from "node:crypto";
import { Logger } from "@nestjs/common";
import { type OutboxHandlerContext, OutboxRelay } from "@nestjs/outbox";
import { InMemoryDisk, StorageServiceError } from "@nestjs/storage";
import { Test, type TestingModule } from "@nestjs/testing";
import { type Job, UnrecoverableError } from "bullmq";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { activityEvents, ActivityRecorder } from "@/core/activity/index.js";
import { ActivityRepository } from "@/core/activity/activity.repository.js";
import type { MailQueue } from "@/core/mail/index.js";
import { DomainEvents, OutboxCoreModule } from "@/core/outbox/index.js";
import type { PdfRenderer, SafeHtml } from "@/core/pdf/index.js";
import type { CompletedJobs } from "@/core/queues/completed-jobs.js";
import { PublicLinksService } from "@/core/public-links/index.js";
import { getProducerToken } from "@/core/queues/index.js";
import { getPurpose, publicKey } from "@/core/storage/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import { FilesRepository } from "@/modules/files/files.repository.js";
import { FilesService } from "@/modules/files/files.service.js";
import { files } from "@/modules/files/files.tables.js";
import { SystemFilesService } from "@/modules/files/system-files.service.js";
import { UsersRepository } from "@/modules/users/users.repository.js";
import { UsersService } from "@/modules/users/users.service.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { FakeClock } from "../../../../test/fakes/clock.js";
import { FAKE_PDF, FakePdfRenderer } from "../../../../test/fakes/pdf-renderer.js";
import { TEST_PUBLIC_LINKS_CONFIG } from "../../../../test/fakes/public-links-config.js";
import { FakeQueueProducer } from "../../../../test/fakes/queue-producer.js";
import { TEST_STORAGE_CONFIG } from "../../../../test/fakes/storage-config.js";
import { insertClient } from "../../../../test/factories/clients.js";
import {
  buildContractSenderSnapshot,
  insertSentContract,
  insertSignedContract,
} from "../../../../test/factories/contracts.js";
import { insertReadyFile } from "../../../../test/factories/files.js";
import { testPublicLinks } from "../../../../test/factories/proposals.js";
import { insertVerifiedUser } from "../../../../test/factories/users.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  testDatabaseModule,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { ContractMailService } from "../contract-mail.service.js";
import { ContractPdfService } from "../contract-pdf.service.js";
import { contractSigned } from "../contracts.events.js";
import { ContractsHandlers } from "../contracts.handlers.js";
import { ContractsProcessor } from "../contracts.processors.js";
import { contractsQueue, type ContractsQueue } from "../contracts.queue.js";
import { ContractsRepository } from "../contracts.repository.js";
import { ContractsService } from "../contracts.service.js";
import { contracts } from "../contracts.tables.js";

const NOW = new Date("2026-12-17T10:00:00.000Z");
const FRONTEND = "https://app.lanx.example";
const MiB = 1024 * 1024;
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

class GatedPdfRenderer extends FakePdfRenderer {
  private waiting: (() => void)[] = [];

  constructor(private readonly expected: number) {
    super();
  }

  override async render(html: string | SafeHtml): Promise<Buffer> {
    const pdf = await super.render(html);
    await new Promise<void>((resolve) => {
      this.waiting.push(resolve);
      if (this.waiting.length === this.expected) for (const release of this.waiting) release();
    });
    return pdf;
  }
}

// TRD §9 rows 18–22, 39–41
describe("Signed contract PDF", () => {
  let db: TestDatabase;
  let moduleRef: TestingModule;
  let events: DomainEvents;
  let relay: OutboxRelay;
  let handlers: ContractsHandlers;
  let clock: FakeClock;
  let privateDisk: InMemoryDisk;
  let publicDisk: InMemoryDisk;
  let filesService: FilesService;
  let systemFiles: SystemFilesService;
  let usersService: UsersService;
  let activityRecorder: ActivityRecorder;
  let renderer: FakePdfRenderer;
  let owner: UserRow;
  let client: ClientRow;
  const producer = new FakeQueueProducer<ContractsQueue>();
  const mail = new FakeQueueProducer<MailQueue>();

  const serviceWith = (pdfRenderer: FakePdfRenderer = renderer) =>
    new ContractPdfService(
      db,
      new ContractsRepository(db),
      filesService,
      systemFiles,
      usersService,
      activityRecorder,
      pdfRenderer as unknown as PdfRenderer,
      new ContractMailService(
        new ContractsRepository(db),
        usersService,
        testPublicLinks,
        { frontEndDomain: FRONTEND } as never,
        mail.asProducer(),
      ),
      producer.asProducer(),
    );

  beforeAll(async () => {
    db = connectTestDatabase();
    moduleRef = await Test.createTestingModule({
      imports: [testDatabaseModule(db), OutboxCoreModule.forRoot("api")],
      providers: [
        ContractsHandlers,
        { provide: ContractsService, useValue: {} },
        { provide: ContractMailService, useValue: {} },
        { provide: getProducerToken(contractsQueue), useValue: producer.asProducer() },
      ],
    }).compile();
    await moduleRef.init();

    events = moduleRef.get(DomainEvents);
    relay = moduleRef.get(OutboxRelay);
    handlers = moduleRef.get(ContractsHandlers);
  });

  afterAll(async () => {
    await moduleRef.close();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    await truncateAllTables(db);
    producer.jobs.clear();
    producer.failWith = undefined;
    mail.jobs.clear();
    mail.failWith = undefined;
    clock = new FakeClock();
    clock.set(NOW);
    privateDisk = new InMemoryDisk();
    publicDisk = new InMemoryDisk();
    const filesRepository = new FilesRepository(db);
    filesService = new FilesService(
      db,
      filesRepository,
      privateDisk,
      clock,
      TEST_STORAGE_CONFIG,
      { ownerQuotaBytes: 1024 * MiB, maxPendingUploads: 20 },
      events,
    );
    systemFiles = new SystemFilesService(db, filesRepository, privateDisk, publicDisk, clock);
    usersService = new UsersService(db, new UsersRepository(db), filesService);
    activityRecorder = new ActivityRecorder(new ActivityRepository(db), clock);
    renderer = new FakePdfRenderer();
    owner = await insertVerifiedUser(db, { timezone: "Africa/Lagos" });
    client = await insertClient(db, owner.id);
  });

  const reload = async (id: string) => {
    const [row] = await db.select().from(contracts).where(eq(contracts.id, id));
    if (!row) throw new Error(`Contract ${id} is gone`);
    return row;
  };
  const contractPdfs = () => db.select().from(files).where(eq(files.purpose, "contract_pdf"));
  const pdfActivity = (id: string) =>
    db
      .select()
      .from(activityEvents)
      .where(
        and(eq(activityEvents.subjectId, id), eq(activityEvents.action, "contract.pdf_generated")),
      );

  const emitSigned = (contractId: string) =>
    db.transaction((tx) =>
      events.add(tx, contractSigned, {
        key: contractId,
        payload: { contractId, ownerId: owner.id, revision: 1 },
      }),
    );

  describe("contracts.render-signed-pdf", () => {
    it("enqueues one render-signed-pdf job once the relay runs (row 18)", async () => {
      const { contract } = await insertSignedContract(db, owner.id, client.id);
      await emitSigned(contract.id);

      expect(await relay.runOnce()).toMatchObject({ published: 1 });

      expect(Object.fromEntries(producer.jobs)).toEqual({
        [`render-signed-pdf-${contract.id}`]: {
          name: "render-signed-pdf",
          data: { contractId: contract.id },
        },
      });
    });

    it("stays at one job however often the event is redelivered (row 18)", async () => {
      const { contract } = await insertSignedContract(db, owner.id, client.id);
      const payload = { contractId: contract.id, ownerId: owner.id, revision: 1 };
      const context = { message: { headers: {} } } as unknown as OutboxHandlerContext;

      await handlers.onContractSigned(payload, context);
      await handlers.onContractSigned(payload, context);
      await emitSigned(contract.id);
      await relay.runOnce();

      expect(producer.jobsNamed("render-signed-pdf")).toHaveLength(1);
    });

    it("throws while the queue is down so the relay retries", async () => {
      const { contract } = await insertSignedContract(db, owner.id, client.id);
      producer.failWith = new Error("Redis down");

      await expect(
        handlers.onContractSigned({ contractId: contract.id, ownerId: owner.id, revision: 1 }, {
          message: { headers: {} },
        } as unknown as OutboxHandlerContext),
      ).rejects.toThrow("Redis down");
      expect(producer.jobs.size).toBe(0);
    });
  });

  describe("renderSignedPdf", () => {
    it("stores a ready contract_pdf, attaches it and records contract.pdf_generated", async () => {
      const { contract } = await insertSignedContract(db, owner.id, client.id);

      await serviceWith().renderSignedPdf(contract.id);

      const [file] = await contractPdfs();
      expect(file).toMatchObject({
        ownerId: owner.id,
        purpose: "contract_pdf",
        source: "system",
        status: "ready",
        originalName: `${contract.number}-signed.pdf`,
        contentType: "application/pdf",
        sizeBytes: FAKE_PDF.length,
        attachedToType: "contract",
        attachedToId: contract.id,
      });
      expect((await reload(contract.id)).signedPdfFileId).toBe(file?.id);
      expect(await pdfActivity(contract.id)).toMatchObject([
        { actor: "system", subjectType: "contract", data: { revision: 1 } },
      ]);
      if (!file?.storageKey) throw new Error("no storage key");
      expect(await privateDisk.exists(file.storageKey)).toBe(true);
    });

    it("renders both signatures and the content hash from the snapshots", async () => {
      const { contract } = await insertSignedContract(db, owner.id, client.id);

      await serviceWith().renderSignedPdf(contract.id);

      const [rendered] = renderer.rendered;
      for (const value of [
        "Sam Owner",
        "Chidi Client",
        "203.0.113.7",
        "198.51.100.4",
        "Mozilla/5.0 Client",
        contract.contentHash ?? "missing",
        contract.clientSnapshot?.email ?? "missing",
        "(Africa/Lagos)",
      ]) {
        expect(rendered).toContain(value);
      }
      expect(rendered).not.toMatch(/https?:\/\//);
    });

    it("writes no second file or activity row when re-run (row 18)", async () => {
      const { contract } = await insertSignedContract(db, owner.id, client.id);
      const service = serviceWith();

      await service.renderSignedPdf(contract.id);
      await service.renderSignedPdf(contract.id);

      expect(await contractPdfs()).toHaveLength(1);
      expect(await pdfActivity(contract.id)).toHaveLength(1);
      expect(renderer.rendered).toHaveLength(1);
    });

    it("attaches one file and releases the other when two runs race (row 19)", async () => {
      const { contract } = await insertSignedContract(db, owner.id, client.id);
      const gated = new GatedPdfRenderer(2);
      const service = serviceWith(gated);

      await Promise.all([
        service.renderSignedPdf(contract.id),
        service.renderSignedPdf(contract.id),
      ]);

      const pdfs = await contractPdfs();
      const attached = pdfs.filter((f) => f.status === "ready" && f.attachedToId === contract.id);
      expect(pdfs).toHaveLength(2);
      expect(attached).toHaveLength(1);
      expect(pdfs.filter((f) => f.status === "deleted")).toHaveLength(1);
      expect((await reload(contract.id)).signedPdfFileId).toBe(attached[0]?.id);
      expect(await pdfActivity(contract.id)).toHaveLength(1);
    });

    it("enqueues one send-contract-signed per party with the PDF attached (row 18)", async () => {
      const { contract, token, clientSignature } = await insertSignedContract(
        db,
        owner.id,
        client.id,
        { signedAt: new Date("2026-12-17T09:30:00.000Z") },
      );

      await serviceWith().renderSignedPdf(contract.id);

      const { signedPdfFileId } = await reload(contract.id);
      const common = {
        number: contract.number,
        title: contract.title,
        clientName: "Acme Ltd",
        signedByName: clientSignature.signerName,
        signedAt: "2026-12-17T09:30:00.000Z",
        timezone: "Africa/Lagos",
        attachments: [{ fileId: signedPdfFileId, fileName: `${contract.number}-signed.pdf` }],
      };
      expect([...mail.jobs.keys()].sort()).toEqual([
        `send-contract-signed-${contract.id}-client`,
        `send-contract-signed-${contract.id}-owner`,
      ]);
      expect(mail.jobs.get(`send-contract-signed-${contract.id}-owner`)?.data).toEqual({
        ...common,
        to: owner.email,
        recipient: "owner",
        url: `${FRONTEND}/contracts/${contract.id}`,
      });
      expect(mail.jobs.get(`send-contract-signed-${contract.id}-client`)?.data).toEqual({
        ...common,
        to: "ada@acme.example",
        recipient: "client",
        fromName: "Studio Nine via Lanx",
        replyTo: "owner@studio.example",
        url: `${TEST_PUBLIC_LINKS_CONFIG.frontendBaseUrl}/p/contracts/${token}`,
      });
    });

    it("keeps the client's link-bearing job short-lived", async () => {
      const { contract } = await insertSignedContract(db, owner.id, client.id);
      const enqueue = mail.enqueue.bind(mail);
      const options: Record<string, unknown> = {};
      mail.enqueue = async (name, data, opts) => {
        options[opts.idempotencyKey] = opts;
        return enqueue(name, data, opts);
      };

      try {
        await serviceWith().renderSignedPdf(contract.id);
      } finally {
        mail.enqueue = enqueue;
      }

      expect(options).toEqual({
        [`${contract.id}-owner`]: { idempotencyKey: `${contract.id}-owner` },
        [`${contract.id}-client`]: {
          idempotencyKey: `${contract.id}-client`,
          removeOnComplete: true,
          removeOnFail: { age: 3600 },
        },
      });
    });

    it("adds no mail job when re-run with the PDF attached (row 18)", async () => {
      const { contract } = await insertSignedContract(db, owner.id, client.id);
      const service = serviceWith();

      await service.renderSignedPdf(contract.id);
      await service.renderSignedPdf(contract.id);

      expect(mail.jobs.size).toBe(2);
      expect(renderer.rendered).toHaveLength(1);
    });

    it("re-enqueues the emails when the PDF is already attached", async () => {
      const { contract } = await insertSignedContract(db, owner.id, client.id);
      await serviceWith().renderSignedPdf(contract.id);
      mail.jobs.clear();

      await serviceWith().renderSignedPdf(contract.id);

      expect(mail.jobs.size).toBe(2);
      expect(renderer.rendered).toHaveLength(1);
    });

    it("emails both parties once when two runs race", async () => {
      const { contract } = await insertSignedContract(db, owner.id, client.id);
      const service = serviceWith(new GatedPdfRenderer(2));

      await Promise.all([
        service.renderSignedPdf(contract.id),
        service.renderSignedPdf(contract.id),
      ]);

      const { signedPdfFileId } = await reload(contract.id);
      expect(mail.jobs.size).toBe(2);
      for (const job of mail.jobs.values()) {
        expect(job.data).toMatchObject({ attachments: [{ fileId: signedPdfFileId }] });
      }
    });

    it("still emails the owner when the client's link can't be revealed (row 31)", async () => {
      const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
      const rotated = new PublicLinksService({
        ...TEST_PUBLIC_LINKS_CONFIG,
        encryptionKey: Buffer.alloc(32, 9),
      }).issue();
      const { contract } = await insertSignedContract(db, owner.id, client.id, {
        publicTokenHash: rotated.hash,
        publicTokenCiphertext: rotated.ciphertext,
      });

      await serviceWith().renderSignedPdf(contract.id);

      expect([...mail.jobs.keys()]).toEqual([`send-contract-signed-${contract.id}-owner`]);
      expect(error).toHaveBeenCalledWith("Public link could not be revealed", {
        contractId: contract.id,
      });
    });

    it("does nothing for a contract that's gone or not signed", async () => {
      const { contract: sent } = await insertSentContract(db, owner.id, client.id);
      const service = serviceWith();

      await service.renderSignedPdf(sent.id);
      await service.renderSignedPdf(randomUUID());

      expect(renderer.rendered).toHaveLength(0);
      expect(await contractPdfs()).toHaveLength(0);
    });

    it("inlines the sender's logo as a data URI", async () => {
      const logo = await insertReadyFile(db, owner.id, "logo", { contentType: "image/png" });
      await publicDisk.put(publicKey("logo", logo.id), PNG, { contentType: "image/png" });
      const { contract } = await insertSignedContract(db, owner.id, client.id, {
        senderSnapshot: { ...buildContractSenderSnapshot(), logoFileId: logo.id },
      });

      await serviceWith().renderSignedPdf(contract.id);

      expect(renderer.rendered[0]).toContain(
        `src="data:image/png;base64,${PNG.toString("base64")}"`,
      );
    });

    it("renders without the logo and warns when the logo file is gone (row 39)", async () => {
      const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
      const { contract } = await insertSignedContract(db, owner.id, client.id, {
        senderSnapshot: { ...buildContractSenderSnapshot(), logoFileId: randomUUID() },
      });

      await serviceWith().renderSignedPdf(contract.id);

      expect(renderer.rendered[0]).not.toContain("<img");
      expect((await reload(contract.id)).signedPdfFileId).not.toBeNull();
      expect(warn).toHaveBeenCalledWith(
        "Logo left out of the signed PDF",
        expect.objectContaining({ contractId: contract.id }),
      );
    });
  });

  describe("ContractsProcessor", () => {
    const processorWith = (service: ContractPdfService) => {
      const processor = new ContractsProcessor(service);
      const completedJobs = { has: vi.fn().mockResolvedValue(false), mark: vi.fn() };
      Object.assign(processor, { completedJobs: completedJobs as unknown as CompletedJobs });
      return processor;
    };
    const jobFor = (contractId: string) =>
      ({
        id: `render-signed-pdf-${contractId}`,
        name: "render-signed-pdf",
        data: { contractId },
        opts: { attempts: 5 },
        attemptsMade: 0,
      }) as unknown as Job;

    it("fails the job for a retry when the renderer throws, leaving no file (rows 20–21)", async () => {
      const { contract } = await insertSignedContract(db, owner.id, client.id);
      vi.spyOn(renderer, "render").mockRejectedValue(new Error("Browser has been closed"));

      const error = await processorWith(serviceWith())
        .process(jobFor(contract.id))
        .catch((err: unknown) => err);

      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(UnrecoverableError);
      expect(await contractPdfs()).toHaveLength(0);
      expect((await reload(contract.id)).signedPdfFileId).toBeNull();
    });

    it("fails the job for a retry when storage is down (row 22)", async () => {
      const { contract } = await insertSignedContract(db, owner.id, client.id);
      vi.spyOn(privateDisk, "put").mockRejectedValue(
        new StorageServiceError({ operation: "put", code: "Timeout", message: "R2 unreachable" }),
      );

      const error = await processorWith(serviceWith())
        .process(jobFor(contract.id))
        .catch((err: unknown) => err);

      expect(error).not.toBeInstanceOf(UnrecoverableError);
      expect((await reload(contract.id)).signedPdfFileId).toBeNull();
    });

    it("fails the job permanently when the PDF is over the contract_pdf cap (row 41)", async () => {
      const { contract } = await insertSignedContract(db, owner.id, client.id);
      vi.spyOn(renderer, "render").mockResolvedValue(
        Buffer.alloc(getPurpose("contract_pdf").maxBytes + 1),
      );

      const error = await processorWith(serviceWith())
        .process(jobFor(contract.id))
        .catch((err: unknown) => err);

      expect(error).toBeInstanceOf(UnrecoverableError);
      expect(await contractPdfs()).toHaveLength(0);
    });
  });
});

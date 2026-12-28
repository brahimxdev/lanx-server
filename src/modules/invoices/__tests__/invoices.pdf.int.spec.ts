import { randomUUID } from "node:crypto";
import { Logger } from "@nestjs/common";
import { InMemoryDisk, StorageServiceError } from "@nestjs/storage";
import { Test, type TestingModule } from "@nestjs/testing";
import { type Job, UnrecoverableError } from "bullmq";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "@/config/index.js";
import { activityEvents, ActivityRecorder } from "@/core/activity/index.js";
import { ActivityRepository } from "@/core/activity/activity.repository.js";
import { formatDateOn, type MailQueue } from "@/core/mail/index.js";
import { DomainEvents, OutboxCoreModule } from "@/core/outbox/index.js";
import type { PdfRenderer, SafeHtml } from "@/core/pdf/index.js";
import type { CompletedJobs } from "@/core/queues/completed-jobs.js";
import { PublicLinksService } from "@/core/public-links/index.js";
import { getPurpose, publicKey } from "@/core/storage/index.js";
import type { ClientsService } from "@/modules/clients/clients.service.js";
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
  insertInvoice,
  insertOpenInvoice,
  insertPaidInvoice,
  insertVoidInvoice,
} from "../../../../test/factories/invoices.js";
import { insertReadyFile } from "../../../../test/factories/files.js";
import { buildSenderSnapshot, testPublicLinks } from "../../../../test/factories/proposals.js";
import { insertVerifiedUser } from "../../../../test/factories/users.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  testDatabaseModule,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { InvoiceMailService } from "../invoice-mail.service.js";
import { InvoicePdfService } from "../invoice-pdf.service.js";
import { InvoicingProcessor } from "../invoices.processors.js";
import type { InvoicingQueue } from "../invoices.queue.js";
import { InvoicesRepository } from "../invoices.repository.js";
import { invoices } from "../invoices.tables.js";

const NOW = new Date("2026-12-17T10:00:00.000Z");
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

// TRD §9 rows 31-35, 37
describe("Invoice PDF", () => {
  let db: TestDatabase;
  let moduleRef: TestingModule;
  let events: DomainEvents;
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
  const producer = new FakeQueueProducer<InvoicingQueue>();
  const mail = new FakeQueueProducer<MailQueue>();

  const serviceWith = (pdfRenderer: FakePdfRenderer = renderer) =>
    new InvoicePdfService(
      db,
      new InvoicesRepository(db),
      filesService,
      systemFiles,
      usersService,
      activityRecorder,
      pdfRenderer as unknown as PdfRenderer,
      new InvoiceMailService(
        new InvoicesRepository(db),
        {} as ClientsService,
        usersService,
        testPublicLinks,
        {} as AppConfig,
        mail.asProducer(),
      ),
      producer.asProducer(),
    );

  beforeAll(async () => {
    db = connectTestDatabase();
    moduleRef = await Test.createTestingModule({
      imports: [testDatabaseModule(db), OutboxCoreModule.forRoot("api")],
    }).compile();
    await moduleRef.init();

    events = moduleRef.get(DomainEvents);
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
    const [row] = await db.select().from(invoices).where(eq(invoices.id, id));
    if (!row) throw new Error(`Invoice ${id} is gone`);
    return row;
  };
  const invoicePdfs = () => db.select().from(files).where(eq(files.purpose, "invoice_pdf"));
  const pdfActivity = (id: string) =>
    db
      .select()
      .from(activityEvents)
      .where(
        and(eq(activityEvents.subjectId, id), eq(activityEvents.action, "invoice.pdf_generated")),
      );

  const senderWithLogo = (logoFileId: string) => ({ ...buildSenderSnapshot(), logoFileId });

  describe("render", () => {
    it("stores one claimed invoice_pdf, sets pdfFileId and records the activity", async () => {
      const { invoice } = await insertOpenInvoice(db, owner.id, client.id);

      await serviceWith().render(invoice.id);

      const pdfs = await invoicePdfs();
      expect(pdfs).toMatchObject([
        {
          ownerId: owner.id,
          source: "system",
          status: "ready",
          originalName: `${invoice.number}.pdf`,
          contentType: "application/pdf",
          sizeBytes: FAKE_PDF.length,
          attachedToType: "invoice",
          attachedToId: invoice.id,
        },
      ]);
      expect((await reload(invoice.id)).pdfFileId).toBe(pdfs[0]?.id);
      expect(await pdfActivity(invoice.id)).toMatchObject([
        { actor: "system", subjectType: "invoice" },
      ]);
      expect(await privateDisk.exists(pdfs[0]!.storageKey!)).toBe(true);
    });

    it("emails the client once, with the PDF attached and a working link", async () => {
      const { invoice, token } = await insertOpenInvoice(db, owner.id, client.id);
      const enqueue = vi.spyOn(mail, "enqueue");

      await serviceWith().render(invoice.id);

      expect([...mail.jobs.keys()]).toEqual([`send-invoice-${invoice.id}`]);
      expect(mail.jobsNamed("send-invoice")[0]?.data).toEqual({
        to: invoice.clientSnapshot!.email,
        fromName: `${invoice.senderSnapshot!.businessName} via Lanx`,
        replyTo: invoice.senderSnapshot!.email,
        businessName: invoice.senderSnapshot!.businessName,
        number: invoice.number,
        amountDue: invoice.amountDue,
        currency: "USD",
        dueOn: "2027-04-01",
        url: `${TEST_PUBLIC_LINKS_CONFIG.frontendBaseUrl}/p/invoices/${token}`,
        attachments: [
          { fileId: (await reload(invoice.id)).pdfFileId, fileName: `${invoice.number}.pdf` },
        ],
      });
      expect(enqueue.mock.calls[0]?.[2]).toEqual({
        idempotencyKey: invoice.id,
        removeOnComplete: true,
        removeOnFail: { age: 3600 },
      });
    });

    it("lets the owner download the attached file", async () => {
      const { invoice } = await insertOpenInvoice(db, owner.id, client.id);
      await serviceWith().render(invoice.id);
      const { pdfFileId } = await reload(invoice.id);
      const signing = new InMemoryDisk({
        signedUrls: { baseUrl: "https://storage.example.test/signed", keys: ["k".repeat(32)] },
      });
      const ownerFiles = new FilesService(
        db,
        new FilesRepository(db),
        signing,
        clock,
        TEST_STORAGE_CONFIG,
        { ownerQuotaBytes: 1024 * MiB, maxPendingUploads: 20 },
        events,
      );

      const { url } = await ownerFiles.createDownloadUrl(owner.id, pdfFileId!, {
        disposition: "attachment",
      });

      expect(new URL(url).searchParams.get("key")).toBe((await invoicePdfs())[0]?.storageKey);
    });

    it("renders from the snapshots, with the issue date in the owner's timezone", async () => {
      const { invoice } = await insertOpenInvoice(db, owner.id, client.id, {
        sentAt: new Date("2026-12-16T23:30:00.000Z"),
      });

      await serviceWith().render(invoice.id);

      const [rendered] = renderer.rendered;
      expect(rendered).toContain(invoice.clientSnapshot!.email);
      expect(rendered).toContain(invoice.senderSnapshot!.businessName);
      expect(rendered).toContain("Discovery workshop");
      expect(rendered).toContain("Logo concepts");
      expect(rendered).toContain(`Issued ${formatDateOn("2026-12-17")}`);
      expect(rendered).not.toMatch(/https?:\/\//);
    });

    it("adds no file, activity row or email when run again", async () => {
      const { invoice } = await insertOpenInvoice(db, owner.id, client.id);

      await serviceWith().render(invoice.id);
      await serviceWith().render(invoice.id);

      expect(await invoicePdfs()).toHaveLength(1);
      expect(await pdfActivity(invoice.id)).toHaveLength(1);
      expect(mail.jobs.size).toBe(1);
      expect(renderer.rendered).toHaveLength(1);
    });

    it("attaches one file, releases the other and emails once when two runs race (row 32)", async () => {
      const { invoice } = await insertOpenInvoice(db, owner.id, client.id);
      const service = serviceWith(new GatedPdfRenderer(2));

      await Promise.all([service.render(invoice.id), service.render(invoice.id)]);

      const pdfs = await invoicePdfs();
      const attached = pdfs.filter((f) => f.status === "ready" && f.attachedToId === invoice.id);
      expect(pdfs).toHaveLength(2);
      expect(attached).toHaveLength(1);
      expect(pdfs.filter((f) => f.status === "deleted")).toHaveLength(1);
      expect((await reload(invoice.id)).pdfFileId).toBe(attached[0]?.id);
      expect(await pdfActivity(invoice.id)).toHaveLength(1);
      expect([...mail.jobs.values()]).toMatchObject([
        { data: { attachments: [{ fileId: attached[0]?.id }] } },
      ]);
    });

    const renderThen = (change: () => Promise<unknown>) => {
      const changing = new FakePdfRenderer();
      vi.spyOn(changing, "render").mockImplementation(async () => {
        await change();
        return Buffer.from(FAKE_PDF);
      });
      return serviceWith(changing);
    };

    it("attaches nothing and emails nobody when voided during the render (row 33)", async () => {
      const { invoice } = await insertOpenInvoice(db, owner.id, client.id);
      const service = renderThen(() =>
        db
          .update(invoices)
          .set({ status: "void", voidedAt: NOW, publicTokenRevokedAt: NOW })
          .where(eq(invoices.id, invoice.id)),
      );

      await service.render(invoice.id);

      expect((await reload(invoice.id)).pdfFileId).toBeNull();
      expect(await invoicePdfs()).toMatchObject([{ status: "deleted" }]);
      expect(await pdfActivity(invoice.id)).toHaveLength(0);
      expect(mail.jobs.size).toBe(0);
    });

    it("shows the invoice as sent but emails what is due now after a part payment", async () => {
      const { invoice } = await insertOpenInvoice(db, owner.id, client.id, {
        amountPaid: 4250,
        amountDue: 200000,
      });

      await serviceWith().render(invoice.id);

      expect(renderer.rendered[0]).toContain("<strong>$2,042.50</strong>");
      expect(mail.jobsNamed("send-invoice")[0]?.data).toMatchObject({ amountDue: 200000 });
    });

    it("attaches a paid invoice's PDF without emailing it", async () => {
      const { invoice } = await insertPaidInvoice(db, owner.id, client.id);

      await serviceWith().render(invoice.id);

      expect((await reload(invoice.id)).pdfFileId).not.toBeNull();
      expect(mail.jobs.size).toBe(0);
    });

    it("does nothing for an invoice that's gone, a draft or void", async () => {
      const { invoice: draft } = await insertInvoice(db, owner.id, client.id);
      const { invoice: voided } = await insertVoidInvoice(db, owner.id, client.id);

      for (const id of [draft.id, voided.id, randomUUID()]) await serviceWith().render(id);

      expect(renderer.rendered).toHaveLength(0);
      expect(mail.jobs.size).toBe(0);
    });

    it("keeps the PDF, logs the id and succeeds when the link can't be revealed (row 37)", async () => {
      const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
      const rotated = new PublicLinksService({
        ...TEST_PUBLIC_LINKS_CONFIG,
        encryptionKey: Buffer.alloc(32, 9),
      }).issue();
      const { invoice } = await insertOpenInvoice(db, owner.id, client.id, {
        publicTokenHash: rotated.hash,
        publicTokenCiphertext: rotated.ciphertext,
      });

      await serviceWith().render(invoice.id);

      expect((await reload(invoice.id)).pdfFileId).not.toBeNull();
      expect(mail.jobs.size).toBe(0);
      expect(error).toHaveBeenCalledWith(
        "Public link could not be revealed, client email not sent",
        { invoiceId: invoice.id },
      );
    });

    it("sends the email on the next run when the mail queue was down", async () => {
      const { invoice } = await insertOpenInvoice(db, owner.id, client.id);
      mail.failWith = new Error("Redis down");
      await expect(serviceWith().render(invoice.id)).rejects.toThrow("Redis down");

      mail.failWith = undefined;
      await serviceWith().render(invoice.id);

      expect(mail.jobs.size).toBe(1);
      expect(await invoicePdfs()).toHaveLength(1);
    });

    it("inlines the sender's logo", async () => {
      const logo = await insertReadyFile(db, owner.id, "logo", { contentType: "image/png" });
      await publicDisk.put(publicKey("logo", logo.id), PNG, { contentType: "image/png" });
      const { invoice } = await insertOpenInvoice(db, owner.id, client.id, {
        senderSnapshot: senderWithLogo(logo.id),
      });

      await serviceWith().render(invoice.id);

      expect(renderer.rendered[0]).toContain(
        `src="data:image/png;base64,${PNG.toString("base64")}"`,
      );
    });

    it("renders without the logo and warns when its file is gone (row 35)", async () => {
      const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
      const { invoice } = await insertOpenInvoice(db, owner.id, client.id, {
        senderSnapshot: senderWithLogo(randomUUID()),
      });

      await serviceWith().render(invoice.id);

      expect(renderer.rendered[0]).not.toContain("<img");
      expect((await reload(invoice.id)).pdfFileId).not.toBeNull();
      expect(warn).toHaveBeenCalledWith(
        "Logo left out of the invoice PDF",
        expect.objectContaining({ invoiceId: invoice.id }),
      );
    });
  });

  describe("InvoicingProcessor", () => {
    const process = (invoiceId: string) => {
      const processor = new InvoicingProcessor(serviceWith());
      const completedJobs = { has: vi.fn().mockResolvedValue(false), mark: vi.fn() };
      Object.assign(processor, { completedJobs: completedJobs as unknown as CompletedJobs });
      return processor
        .process({
          id: `render-invoice-pdf-${invoiceId}`,
          name: "render-invoice-pdf",
          data: { invoiceId },
          opts: { attempts: 5 },
          attemptsMade: 0,
        } as unknown as Job)
        .catch((err: unknown) => err);
    };

    const expectNothingAttached = async (id: string) => {
      expect((await reload(id)).pdfFileId).toBeNull();
      expect(mail.jobs.size).toBe(0);
    };

    it("fails for a retry when the renderer crashes (row 31)", async () => {
      const { invoice } = await insertOpenInvoice(db, owner.id, client.id);
      vi.spyOn(renderer, "render").mockRejectedValue(new Error("Browser has been closed"));

      const error = await process(invoice.id);

      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(UnrecoverableError);
      await expectNothingAttached(invoice.id);
    });

    it("fails for a retry when storage is down (row 31)", async () => {
      const { invoice } = await insertOpenInvoice(db, owner.id, client.id);
      vi.spyOn(privateDisk, "put").mockRejectedValue(
        new StorageServiceError({ operation: "put", code: "Timeout", message: "R2 unreachable" }),
      );

      const error = await process(invoice.id);

      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(UnrecoverableError);
      await expectNothingAttached(invoice.id);
    });

    it("fails permanently when the PDF is over the cap (row 34)", async () => {
      const { invoice } = await insertOpenInvoice(db, owner.id, client.id);
      vi.spyOn(renderer, "render").mockResolvedValue(
        Buffer.alloc(getPurpose("invoice_pdf").maxBytes + 1),
      );

      expect(await process(invoice.id)).toBeInstanceOf(UnrecoverableError);
      expect(await invoicePdfs()).toHaveLength(0);
      await expectNothingAttached(invoice.id);
    });
  });
});

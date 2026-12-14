import { createHash } from "node:crypto";
import { InMemoryDisk, StorageServiceError } from "@nestjs/storage";
import { Test, type TestingModule } from "@nestjs/testing";
import { type OutboxHandlerContext, OutboxRelay } from "@nestjs/outbox";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DomainEvents, OutboxCoreModule, TRACE_ID_HEADER } from "@/core/outbox/index.js";
import { getProducerToken } from "@/core/queues/index.js";
import { type FilePurpose, getPurpose, privateKey, publicKey } from "@/core/storage/index.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { type FileFixture, fileFixture } from "../../../../test/fixtures/files/fixtures.js";
import { FakeClock } from "../../../../test/fakes/clock.js";
import { insertFile, readyFields } from "../../../../test/factories/files.js";
import { insertUser } from "../../../../test/factories/users.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  testDatabaseModule,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import type { FileRejectionReason } from "../domain/file-status.js";
import { FileProcessingService } from "../file-processing.service.js";
import { fileUploaded } from "../files.events.js";
import { FilesHandlers } from "../files.handlers.js";
import { filesQueue } from "../files.queue.js";
import { FilesRepository } from "../files.repository.js";
import type { FileRow } from "../files.tables.js";

const PUBLIC_CACHE_CONTROL = "public, max-age=31536000, immutable";

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

const storageOutage = () =>
  new StorageServiceError({ operation: "get", code: "Timeout", message: "R2 unreachable" });

describe("FileProcessingService.process", () => {
  let db: TestDatabase;
  let repository: FilesRepository;
  let privateDisk: InMemoryDisk;
  let publicDisk: InMemoryDisk;
  let clock: FakeClock;
  let service: FileProcessingService;
  let owner: UserRow;

  /** A `processing` upload of `fixture`, staged as declared. */
  const stagedFile = async (
    purpose: FilePurpose,
    fixture: FileFixture,
    declaredContentType: string,
    { stage = true }: { stage?: boolean } = {},
  ): Promise<FileRow> => {
    const bytes = fileFixture(fixture);
    const file = await insertFile(db, owner.id, {
      purpose,
      visibility: getPurpose(purpose).visibility,
      status: "processing",
      declaredContentType,
      declaredSizeBytes: bytes.length,
      completedAt: clock.now(),
    });
    if (stage && file.stagingKey) {
      await privateDisk.put(file.stagingKey, bytes, { contentType: declaredContentType });
    }
    return file;
  };

  const process = (fileId: string, isLastAttempt = false) =>
    service.process(fileId, { isLastAttempt });

  const reload = async (fileId: string): Promise<FileRow> => {
    const row = await repository.findById(fileId);
    if (!row) throw new Error(`File ${fileId} is gone`);
    return row;
  };

  beforeAll(() => {
    db = connectTestDatabase();
    repository = new FilesRepository(db);
  });

  afterAll(async () => {
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    await truncateAllTables(db);
    privateDisk = new InMemoryDisk();
    publicDisk = new InMemoryDisk();
    clock = new FakeClock();
    service = new FileProcessingService(db, repository, privateDisk, publicDisk, clock);
    owner = await insertUser(db);
  });

  describe("ready", () => {
    it.each([
      ["avatar", "photo.jpg", "image/jpeg", "image/webp", 512, 512],
      ["logo", "logo-alpha.png", "image/png", "image/webp", 300, 200],
    ] as const)(
      "promotes a public %s to the public disk as WebP",
      async (purpose, fixture, declared, contentType, width, height) => {
        const file = await stagedFile(purpose, fixture, declared);

        await process(file.id);

        const key = publicKey(purpose, file.id);
        const stored = await publicDisk.getBuffer(key);
        expect(await reload(file.id)).toMatchObject({
          status: "ready",
          storageKey: key,
          contentType,
          sizeBytes: stored.length,
          checksumSha256: sha256(stored),
          width,
          height,
          readyAt: clock.now(),
          stagingKey: null,
          rejectionReason: null,
        });
        expect(publicDisk.keys()).toEqual([key]);
        expect(privateDisk.keys()).toEqual([]);
      },
    );

    it("stores public objects as immutable WebP", async () => {
      const file = await stagedFile("avatar", "photo.jpg", "image/jpeg");

      await process(file.id);

      expect(await publicDisk.stat(publicKey("avatar", file.id))).toMatchObject({
        contentType: "image/webp",
        cacheControl: PUBLIC_CACHE_CONTROL,
      });
    });

    it.each([
      ["photo.jpg", "image/jpeg", 600, 400],
      ["photo.webp", "image/webp", 400, 300],
    ] as const)(
      "re-encodes a %s receipt to JPEG on the private disk",
      async (fixture, declared, width, height) => {
        const file = await stagedFile("receipt", fixture, declared);

        await process(file.id);

        const key = privateKey(owner.id, "receipt", file.id);
        const stored = await privateDisk.getBuffer(key);
        expect(await reload(file.id)).toMatchObject({
          status: "ready",
          storageKey: key,
          contentType: "image/jpeg",
          sizeBytes: stored.length,
          checksumSha256: sha256(stored),
          width,
          height,
          stagingKey: null,
        });
        expect(privateDisk.keys()).toEqual([key]);
        expect((await privateDisk.stat(key)).contentDisposition).toBeUndefined();
        expect(publicDisk.keys()).toEqual([]);
      },
    );

    it("keeps a receipt PDF's bytes as uploaded", async () => {
      const pdf = fileFixture("receipt.pdf");
      const file = await stagedFile("receipt", "receipt.pdf", "application/pdf");

      await process(file.id);

      const key = privateKey(owner.id, "receipt", file.id);
      expect(await privateDisk.getBuffer(key)).toEqual(pdf);
      expect(await reload(file.id)).toMatchObject({
        status: "ready",
        storageKey: key,
        contentType: "application/pdf",
        sizeBytes: pdf.length,
        checksumSha256: sha256(pdf),
        width: null,
        height: null,
        stagingKey: null,
      });
      expect(privateDisk.keys()).toEqual([key]);
    });
  });

  describe("rejected", () => {
    it.each<[FilePurpose, FileFixture, string, FileRejectionReason]>([
      ["avatar", "renamed-exe.png", "image/png", "type_not_allowed"],
      ["receipt", "png-declared-as-pdf.png", "application/pdf", "type_mismatch"],
      ["avatar", "huge-60mp.png", "image/png", "image_too_large"],
      ["receipt", "encrypted.pdf", "application/pdf", "pdf_encrypted"],
      ["receipt", "truncated.jpg", "image/jpeg", "corrupt"],
    ])(
      "rejects a %s from %s as %s and keeps no object",
      async (purpose, fixture, declared, reason) => {
        const file = await stagedFile(purpose, fixture, declared);

        await process(file.id);

        expect(await reload(file.id)).toMatchObject({
          status: "rejected",
          rejectionReason: reason,
          stagingKey: null,
          storageKey: null,
        });
        expect(privateDisk.keys()).toEqual([]);
        expect(publicDisk.keys()).toEqual([]);
      },
    );

    it("rejects a file whose staging object is gone as corrupt", async () => {
      const file = await stagedFile("receipt", "receipt.pdf", "application/pdf", { stage: false });

      await process(file.id);

      expect(await reload(file.id)).toMatchObject({
        status: "rejected",
        rejectionReason: "corrupt",
      });
    });
  });

  describe("redelivery", () => {
    it.each([
      ["ready", (ownerId: string, id: string) => readyFields(ownerId, id)],
      [
        "rejected",
        () => ({
          status: "rejected" as const,
          rejectionReason: "corrupt" as const,
          stagingKey: null,
        }),
      ],
    ])("does nothing for a %s file", async (_status, fields) => {
      const file = await insertFile(db, owner.id, { purpose: "receipt" });
      await repository.updateStatus(db, file.id, ["pending"], fields(owner.id, file.id));
      const before = await reload(file.id);
      const put = vi.spyOn(privateDisk, "put");
      const copy = vi.spyOn(privateDisk, "copy");

      await process(file.id);

      expect(await reload(file.id)).toEqual(before);
      expect(put).not.toHaveBeenCalled();
      expect(copy).not.toHaveBeenCalled();
    });

    it("ignores an unknown file", async () => {
      await expect(process("0193a2b4-5c6d-7e8f-9a0b-1c2d3e4f5a6b")).resolves.toBeUndefined();
    });
  });

  describe("storage outage", () => {
    it("throws for a retry and leaves the file processing", async () => {
      const file = await stagedFile("receipt", "receipt.pdf", "application/pdf");
      vi.spyOn(privateDisk, "getBuffer").mockRejectedValue(storageOutage());

      await expect(process(file.id)).rejects.toBeInstanceOf(StorageServiceError);

      expect(await reload(file.id)).toMatchObject({
        status: "processing",
        stagingKey: file.stagingKey,
      });
      expect(privateDisk.keys()).toEqual([file.stagingKey]);
    });

    it("rejects the file as processing_failed on the last attempt, then throws", async () => {
      const file = await stagedFile("receipt", "receipt.pdf", "application/pdf");
      vi.spyOn(privateDisk, "getBuffer").mockRejectedValue(storageOutage());

      await expect(process(file.id, true)).rejects.toBeInstanceOf(StorageServiceError);

      expect(await reload(file.id)).toMatchObject({
        status: "rejected",
        rejectionReason: "processing_failed",
        stagingKey: null,
      });
      expect(privateDisk.keys()).toEqual([]);
    });

    it("keeps the file processing when the public write fails", async () => {
      const file = await stagedFile("avatar", "photo.jpg", "image/jpeg");
      vi.spyOn(publicDisk, "put").mockRejectedValue(storageOutage());

      await expect(process(file.id)).rejects.toBeInstanceOf(StorageServiceError);

      expect(await reload(file.id)).toMatchObject({ status: "processing" });
      expect(publicDisk.keys()).toEqual([]);
    });
  });

  describe("concurrency", () => {
    it.each([
      ["avatar", "photo.jpg", "image/jpeg"],
      ["receipt", "receipt.pdf", "application/pdf"],
    ] as const)(
      "ends two concurrent runs on a %s with one ready file and one object",
      async (purpose, fixture, declared) => {
        const file = await stagedFile(purpose, fixture, declared);

        await Promise.all([process(file.id), process(file.id)]);

        const row = await reload(file.id);
        expect(row).toMatchObject({ status: "ready", stagingKey: null });
        const objects = [...privateDisk.keys(), ...publicDisk.keys()];
        expect(objects).toEqual([row.storageKey]);
      },
    );
  });
});

describe("FilesHandlers", () => {
  let db: TestDatabase;
  let moduleRef: TestingModule;
  let events: DomainEvents;
  let relay: OutboxRelay;
  let handlers: FilesHandlers;
  let owner: UserRow;

  /** Stands in for BullMQ: a job id already queued or completed is never added twice. */
  const jobs = new Map<string, unknown>();
  const producer = {
    enqueue: vi.fn(
      async (name: string, data: unknown, { idempotencyKey }: { idempotencyKey: string }) => {
        const jobId = `${name}-${idempotencyKey}`;
        if (!jobs.has(jobId)) jobs.set(jobId, data);
      },
    ),
  };

  const emitUploaded = (fileId: string) =>
    db.transaction((tx) =>
      events.add(tx, fileUploaded, { key: fileId, payload: { fileId, ownerId: owner.id } }),
    );

  beforeAll(async () => {
    db = connectTestDatabase();
    // The "api" role: relay off, so each test drives delivery with `runOnce()`.
    moduleRef = await Test.createTestingModule({
      imports: [testDatabaseModule(db), OutboxCoreModule.forRoot("api")],
      providers: [FilesHandlers, { provide: getProducerToken(filesQueue), useValue: producer }],
    }).compile();
    await moduleRef.init();

    events = moduleRef.get(DomainEvents);
    relay = moduleRef.get(OutboxRelay);
    handlers = moduleRef.get(FilesHandlers);
  });

  afterAll(async () => {
    await moduleRef.close();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    jobs.clear();
    producer.enqueue.mockClear();
    owner = await insertUser(db);
  });

  it("enqueues process-file once, keyed by the file, however often the event arrives", async () => {
    const file = await insertFile(db, owner.id, { status: "processing" });
    await emitUploaded(file.id);
    await emitUploaded(file.id);

    expect(await relay.runOnce()).toMatchObject({ published: 2 });
    await handlers.onFileUploaded({ fileId: file.id, ownerId: owner.id }, handlerContext());

    expect(producer.enqueue).toHaveBeenCalledTimes(3);
    for (const call of producer.enqueue.mock.calls) {
      expect(call).toEqual(["process-file", { fileId: file.id }, { idempotencyKey: file.id }]);
    }
    expect([...jobs.keys()]).toEqual([`process-file-${file.id}`]);
  });

  it("continues the upload's trace from the event's traceId header", async () => {
    const file = await insertFile(db, owner.id, { status: "processing" });

    await handlers.onFileUploaded(
      { fileId: file.id, ownerId: owner.id },
      handlerContext({ [TRACE_ID_HEADER]: "0193f3c2-trace" }),
    );

    expect(producer.enqueue).toHaveBeenCalledWith(
      "process-file",
      { fileId: file.id },
      { idempotencyKey: file.id, traceId: "0193f3c2-trace" },
    );
  });
});

/** The second argument of an outbox handler, with only the message headers the handler reads. */
const handlerContext = (headers: Record<string, string> = {}) =>
  ({ message: { headers } }) as unknown as OutboxHandlerContext;

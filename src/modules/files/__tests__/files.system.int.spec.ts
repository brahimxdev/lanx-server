import { createHash, randomUUID } from "node:crypto";
import { InMemoryDisk, StorageServiceError } from "@nestjs/storage";
import { Test, type TestingModule } from "@nestjs/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DomainEvents, OutboxCoreModule } from "@/core/outbox/index.js";
import { privateKey, type SystemPurpose } from "@/core/storage/index.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { FakeClock } from "../../../../test/fakes/clock.js";
import { FakeQueueProducer } from "../../../../test/fakes/queue-producer.js";
import { TEST_STORAGE_CONFIG } from "../../../../test/fakes/storage-config.js";
import { insertUser } from "../../../../test/factories/users.js";
import { fileFixture } from "../../../../test/fixtures/files/fixtures.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  testDatabaseModule,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { FileProcessingService, type StoreSystemFileArgs } from "../file-processing.service.js";
import type { FilesQueue } from "../files.queue.js";
import { FilesRepository } from "../files.repository.js";
import { FilesService } from "../files.service.js";
import { type FileRow, files } from "../files.tables.js";

const MiB = 1024 * 1024;

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

const storageOutage = () =>
  new StorageServiceError({ operation: "put", code: "Timeout", message: "R2 unreachable" });

describe("FileProcessingService.storeSystemFile", () => {
  let db: TestDatabase;
  let moduleRef: TestingModule;
  let repository: FilesRepository;
  let privateDisk: InMemoryDisk;
  let clock: FakeClock;
  let processing: FileProcessingService;
  let service: FilesService;
  let owner: UserRow;
  let pdf: Buffer;

  const store = (overrides: Partial<StoreSystemFileArgs> = {}) =>
    processing.storeSystemFile({
      ownerId: owner.id,
      purpose: "invoice_pdf",
      body: pdf,
      contentType: "application/pdf",
      fileName: "INV-0042.pdf",
      ...overrides,
    });

  const reload = async (fileId: string): Promise<FileRow> => {
    const row = await repository.findById(fileId);
    if (!row) throw new Error(`File ${fileId} is gone`);
    return row;
  };

  beforeAll(async () => {
    db = connectTestDatabase();
    repository = new FilesRepository(db);
    pdf = fileFixture("receipt.pdf");
    moduleRef = await Test.createTestingModule({
      imports: [testDatabaseModule(db), OutboxCoreModule.forRoot("api")],
    }).compile();
  });

  afterAll(async () => {
    await moduleRef.close();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    await truncateAllTables(db);
    privateDisk = new InMemoryDisk({
      signedUrls: { baseUrl: "https://api.example.test/storage", keys: ["k".repeat(32)] },
    });
    clock = new FakeClock();
    processing = new FileProcessingService(
      db,
      repository,
      privateDisk,
      new InMemoryDisk(),
      clock,
      new FakeQueueProducer<FilesQueue>().asProducer(),
    );
    service = new FilesService(
      db,
      repository,
      privateDisk,
      clock,
      TEST_STORAGE_CONFIG,
      { ownerQuotaBytes: 1024 * MiB, maxPendingUploads: 20 },
      moduleRef.get(DomainEvents),
    );
    owner = await insertUser(db);
  });

  describe("stored", () => {
    it.each<[SystemPurpose, string]>([
      ["invoice_pdf", "invoice"],
      ["contract_pdf", "contract"],
    ])("stores a %s ready and unattached, then its owner claims it", async (purpose, refType) => {
      const { fileId } = await store({ purpose });

      const key = privateKey(owner.id, purpose, fileId);
      expect(await reload(fileId)).toMatchObject({
        ownerId: owner.id,
        purpose,
        visibility: "private",
        source: "system",
        status: "ready",
        originalName: "INV-0042.pdf",
        declaredContentType: "application/pdf",
        declaredSizeBytes: pdf.length,
        storageKey: key,
        contentType: "application/pdf",
        sizeBytes: pdf.length,
        checksumSha256: sha256(pdf),
        readyAt: clock.now(),
        stagingKey: null,
        attachedToType: null,
        attachedToId: null,
      });
      expect(privateDisk.keys()).toEqual([key]);

      const ref = { type: refType, id: randomUUID() };
      await db.transaction((tx) => service.claim(tx, { ownerId: owner.id, fileId, purpose, ref }));

      expect(await reload(fileId)).toMatchObject({
        attachedToType: ref.type,
        attachedToId: ref.id,
        attachedAt: clock.now(),
      });
    });

    it("stores the exact bytes, typed as a PDF, with their SHA-256", async () => {
      const { fileId } = await store();

      const row = await reload(fileId);
      const stored = await privateDisk.getBuffer(privateKey(owner.id, "invoice_pdf", fileId));
      expect(stored).toEqual(pdf);
      expect(row.checksumSha256).toBe(sha256(stored));
      expect(await privateDisk.stat(privateKey(owner.id, "invoice_pdf", fileId))).toMatchObject({
        contentType: "application/pdf",
        size: pdf.length,
      });
    });

    it("cleans the file name", async () => {
      const { fileId } = await store({ fileName: "../exports/INV-0042.pdf" });

      expect((await reload(fileId)).originalName).toBe("INV-0042.pdf");
    });

    it("serves the file through a signed download URL", async () => {
      const { fileId } = await store();

      const download = await service.createDownloadUrl(owner.id, fileId, {
        disposition: "attachment",
      });

      const signed = new URL(download.url).searchParams;
      expect(signed.get("key")).toBe(privateKey(owner.id, "invoice_pdf", fileId));
      expect(signed.get("disposition")).toBe('attachment; filename="INV-0042.pdf"');
      expect(download.expiresAt).toEqual(new Date(clock.now().getTime() + 5 * 60 * 1000));
    });
  });

  describe("failures", () => {
    it("throws and inserts no row when the body is over the purpose's cap", async () => {
      await expect(store({ body: Buffer.alloc(20 * MiB + 1) })).rejects.toThrow(/cap/);

      expect(await db.$count(files)).toBe(0);
      expect(privateDisk.keys()).toEqual([]);
    });

    it("leaves the row processing when the write fails", async () => {
      vi.spyOn(privateDisk, "put").mockRejectedValue(storageOutage());

      await expect(store()).rejects.toBeInstanceOf(StorageServiceError);

      const rows = await db.select().from(files);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ source: "system", status: "processing", storageKey: null });
      expect(privateDisk.keys()).toEqual([]);
    });

    it("removes the object and throws when the row was rejected during the write", async () => {
      const put = privateDisk.put.bind(privateDisk);
      vi.spyOn(privateDisk, "put").mockImplementation(async (key, body, options) => {
        // The reconcile job gives up on the row while the write is running.
        const [row] = await db.select().from(files);
        if (!row) throw new Error("No row before the write");
        await repository.updateStatus(db, row.id, ["processing"], {
          status: "rejected",
          rejectionReason: "processing_failed",
        });
        return put(key, body, options);
      });

      await expect(store()).rejects.toThrow(/left processing/);

      const [row] = await db.select().from(files);
      expect(row).toMatchObject({ status: "rejected", storageKey: null });
      expect(privateDisk.keys()).toEqual([]);
    });
  });
});

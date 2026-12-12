import { randomUUID } from "node:crypto";
import { InMemoryDisk } from "@nestjs/storage";
import { Test, type TestingModule } from "@nestjs/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FilesConfig } from "@/config/index.js";
import { AppException } from "@/core/errors/index.js";
import { DomainEvents, OutboxCoreModule } from "@/core/outbox/index.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { FakeClock } from "../../../../test/fakes/clock.js";
import { TEST_STORAGE_CONFIG } from "../../../../test/fakes/storage-config.js";
import { insertFile, readyFields } from "../../../../test/factories/files.js";
import { insertUser } from "../../../../test/factories/users.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  testDatabaseModule,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { FilesMapper } from "../files.mapper.js";
import { FilesRepository } from "../files.repository.js";
import type { CreateUploadRequest } from "../files.schemas.js";
import { FilesService } from "../files.service.js";

const MiB = 1024 * 1024;
const UPLOAD_TTL_MS = 10 * 60 * 1000;

const receipt = (overrides: Partial<CreateUploadRequest> = {}): CreateUploadRequest => ({
  purpose: "receipt",
  fileName: "fuel.pdf",
  contentType: "application/pdf",
  sizeBytes: 482_113,
  ...overrides,
});

/** The error code a rejected promise carries, or a failure when it resolved. */
const errorCodeOf = async (promise: Promise<unknown>): Promise<string> => {
  const error = await promise.then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(AppException);
  return (error as AppException).code;
};

describe("FilesService.createUpload", () => {
  let db: TestDatabase;
  let moduleRef: TestingModule;
  let events: DomainEvents;
  let repository: FilesRepository;
  let disk: InMemoryDisk;
  let clock: FakeClock;
  let ownerA: UserRow;
  let ownerB: UserRow;

  const createService = (files: Partial<FilesConfig> = {}) =>
    new FilesService(
      db,
      repository,
      disk,
      clock,
      TEST_STORAGE_CONFIG,
      { ownerQuotaBytes: 1024 * MiB, maxPendingUploads: 20, ...files },
      events,
    );

  beforeAll(async () => {
    db = connectTestDatabase();
    repository = new FilesRepository(db);
    moduleRef = await Test.createTestingModule({
      imports: [testDatabaseModule(db), OutboxCoreModule.forRoot("api")],
    }).compile();
    events = moduleRef.get(DomainEvents);
  });

  afterAll(async () => {
    await moduleRef.close();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    disk = new InMemoryDisk({
      signedUrls: { baseUrl: "https://api.example.test/storage", keys: ["k".repeat(32)] },
    });
    clock = new FakeClock();
    ownerA = await insertUser(db);
    ownerB = await insertUser(db);
  });

  describe("success", () => {
    it("inserts a pending row and returns a PUT signed for the declared type and length", async () => {
      const { file, upload } = await createService().createUpload(ownerA.id, receipt());

      const expectedExpiry = new Date(clock.now().getTime() + UPLOAD_TTL_MS);
      expect(upload).toMatchObject({ method: "PUT", expiresAt: expectedExpiry });
      expect(upload.url).toMatch(/^https:\/\/api\.example\.test\/storage/);
      expect(upload.headers).toMatchObject({
        "Content-Type": "application/pdf",
        "Content-Length": "482113",
      });

      const row = await repository.findByIdForOwner(ownerA.id, file.id);
      expect(row).toMatchObject({
        id: file.id,
        ownerId: ownerA.id,
        purpose: "receipt",
        visibility: "private",
        source: "upload",
        status: "pending",
        originalName: "fuel.pdf",
        declaredContentType: "application/pdf",
        declaredSizeBytes: 482_113,
        stagingKey: `staging/${ownerA.id}/${file.id}`,
        uploadExpiresAt: expectedExpiry,
        storageKey: null,
      });
      expect(disk.keys()).toEqual([]);
    });

    it("signs and stores the cleaned content type and file name", async () => {
      const { file, upload } = await createService().createUpload(
        ownerA.id,
        receipt({ contentType: "Image/JPEG; charset=binary", fileName: "../../etc/scan.jpg" }),
      );

      expect(upload.headers["Content-Type"]).toBe("image/jpeg");
      expect(file).toMatchObject({ declaredContentType: "image/jpeg", originalName: "scan.jpg" });
    });

    it("takes visibility from the purpose registry", async () => {
      const { file } = await createService().createUpload(
        ownerA.id,
        receipt({ purpose: "avatar", contentType: "image/png", fileName: "me.png" }),
      );
      expect(file.visibility).toBe("public");
    });

    it("maps to the documented response shape", async () => {
      const created = await createService().createUpload(ownerA.id, receipt());
      const response = new FilesMapper(TEST_STORAGE_CONFIG).toCreateUploadResponse(created);

      expect(response).toEqual({
        file: {
          id: created.file.id,
          purpose: "receipt",
          status: "pending",
          originalName: "fuel.pdf",
          contentType: null,
          sizeBytes: null,
          width: null,
          height: null,
          url: null,
          rejectionReason: null,
          createdAt: created.file.createdAt.toISOString(),
          readyAt: null,
        },
        upload: {
          method: "PUT",
          url: created.upload.url,
          headers: created.upload.headers,
          expiresAt: "2026-12-08T10:15:00.000Z",
        },
      });
    });
  });

  describe("validation", () => {
    it("refuses a system-only purpose", async () => {
      const code = await errorCodeOf(
        createService().createUpload(ownerA.id, receipt({ purpose: "invoice_pdf" })),
      );
      expect(code).toBe("FILE_PURPOSE_NOT_UPLOADABLE");
    });

    it.each(["image/svg+xml", "text/html", "image/heic", ""])(
      "refuses the content type %j",
      async (contentType) => {
        const code = await errorCodeOf(
          createService().createUpload(ownerA.id, receipt({ contentType })),
        );
        expect(code).toBe("FILE_TYPE_NOT_ALLOWED");
      },
    );

    it("refuses a PDF as an avatar", async () => {
      const code = await errorCodeOf(
        createService().createUpload(ownerA.id, receipt({ purpose: "avatar" })),
      );
      expect(code).toBe("FILE_TYPE_NOT_ALLOWED");
    });

    it("accepts exactly the purpose max and refuses one byte more", async () => {
      const service = createService();
      await expect(
        service.createUpload(ownerA.id, receipt({ sizeBytes: 10 * MiB })),
      ).resolves.toBeDefined();

      const code = await errorCodeOf(
        service.createUpload(ownerA.id, receipt({ sizeBytes: 10 * MiB + 1 })),
      );
      expect(code).toBe("FILE_TOO_LARGE");
    });

    it("refuses a 21st pending upload, counting only pending rows", async () => {
      for (let i = 0; i < 19; i++) await insertFile(db, ownerA.id);
      await insertFile(db, ownerA.id, { status: "expired" });
      const readyId = randomUUID();
      await insertFile(db, ownerA.id, { id: readyId, ...readyFields(ownerA.id, readyId) });

      const service = createService();
      await expect(service.createUpload(ownerA.id, receipt())).resolves.toBeDefined();

      const code = await errorCodeOf(service.createUpload(ownerA.id, receipt()));
      expect(code).toBe("FILE_TOO_MANY_PENDING");
    });

    it("refuses an upload that would exceed the quota", async () => {
      await insertFile(db, ownerA.id, { declaredSizeBytes: 600 });
      const service = createService({ ownerQuotaBytes: 1000 });

      await expect(
        service.createUpload(ownerA.id, receipt({ sizeBytes: 400 })),
      ).resolves.toBeDefined();

      const code = await errorCodeOf(service.createUpload(ownerA.id, receipt({ sizeBytes: 1 })));
      expect(code).toBe("FILE_QUOTA_EXCEEDED");
    });

    it("leaves no row behind when a check fails", async () => {
      await errorCodeOf(createService({ ownerQuotaBytes: 10 }).createUpload(ownerA.id, receipt()));
      expect(await repository.countPendingForOwner(ownerA.id)).toBe(0);
    });
  });

  describe("ownership", () => {
    it("builds the staging key from the caller's id", async () => {
      const { file } = await createService().createUpload(ownerB.id, receipt());
      expect(file.stagingKey).toBe(`staging/${ownerB.id}/${file.id}`);
      expect(await repository.findByIdForOwner(ownerA.id, file.id)).toBeNull();
    });

    it("counts only the caller's files toward the pending cap and the quota", async () => {
      for (let i = 0; i < 20; i++) await insertFile(db, ownerB.id, { declaredSizeBytes: 100 });

      const service = createService({ ownerQuotaBytes: 1000 });
      await expect(
        service.createUpload(ownerA.id, receipt({ sizeBytes: 1000 })),
      ).resolves.toBeDefined();
    });
  });

  describe("concurrency", () => {
    it("never lets parallel requests overshoot the quota", async () => {
      const sizeBytes = 1000;
      const allowed = 5;
      const service = createService({ ownerQuotaBytes: allowed * sizeBytes });

      const results = await Promise.allSettled(
        Array.from({ length: 10 }, () => service.createUpload(ownerA.id, receipt({ sizeBytes }))),
      );

      const fulfilled = results.filter((result) => result.status === "fulfilled");
      const rejected = results.filter((result) => result.status === "rejected");
      expect(fulfilled).toHaveLength(allowed);
      for (const result of rejected) {
        expect((result.reason as AppException).code).toBe("FILE_QUOTA_EXCEEDED");
      }
      expect(await repository.sumQuotaBytesForOwner(ownerA.id)).toBe(allowed * sizeBytes);
    });
  });
});

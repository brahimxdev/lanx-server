import { randomUUID } from "node:crypto";
import { InMemoryDisk } from "@nestjs/storage";
import { Test, type TestingModule } from "@nestjs/testing";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppException } from "@/core/errors/index.js";
import { DomainEvents, OutboxCoreModule } from "@/core/outbox/index.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { FakeClock } from "../../../../test/fakes/clock.js";
import { TEST_STORAGE_CONFIG } from "../../../../test/fakes/storage-config.js";
import { insertFile } from "../../../../test/factories/files.js";
import { insertUser } from "../../../../test/factories/users.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  testDatabaseModule,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { UPLOAD_GRACE_MS } from "../domain/upload-completion.js";
import { FilesRepository } from "../files.repository.js";
import { FilesService } from "../files.service.js";
import type { FileRow } from "../files.tables.js";

const MiB = 1024 * 1024;
const UPLOAD_TTL_MS = 10 * 60 * 1000;

const PDF = Buffer.from("%PDF-1.7\n% complete test\n%%EOF\n");

/** The error code a rejected promise carries, or a failure when it resolved. */
const errorCodeOf = async (promise: Promise<unknown>): Promise<string> => {
  const error = await promise.then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(AppException);
  return (error as AppException).code;
};

describe("FilesService.completeUpload", () => {
  let db: TestDatabase;
  let moduleRef: TestingModule;
  let events: DomainEvents;
  let repository: FilesRepository;
  let disk: InMemoryDisk;
  let clock: FakeClock;
  let service: FilesService;
  let owner: UserRow;
  let otherOwner: UserRow;

  const outboxMessages = async () => {
    const { rows } = await db.execute<{ topic: string; key: string; payload: unknown }>(
      sql`select topic, key, payload from nest_outbox.messages order by seq`,
    );
    return rows;
  };

  /** A pending receipt upload, with `body` staged under `contentType` unless `stage` is false. */
  const pendingUpload = async (
    options: { body?: Buffer; contentType?: string; stage?: boolean } = {},
  ): Promise<FileRow> => {
    const { body = PDF, contentType = "application/pdf", stage = true } = options;
    const { file } = await service.createUpload(owner.id, {
      purpose: "receipt",
      fileName: "fuel.pdf",
      contentType: "application/pdf",
      sizeBytes: PDF.length,
    });
    if (stage && file.stagingKey) await disk.put(file.stagingKey, body, { contentType });
    return file;
  };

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
    vi.restoreAllMocks();
    await truncateAllTables(db);
    disk = new InMemoryDisk({
      signedUrls: { baseUrl: "https://api.example.test/storage", keys: ["k".repeat(32)] },
    });
    clock = new FakeClock();
    service = new FilesService(
      db,
      repository,
      disk,
      clock,
      TEST_STORAGE_CONFIG,
      { ownerQuotaBytes: 1024 * MiB, maxPendingUploads: 20 },
      events,
    );
    owner = await insertUser(db);
    otherOwner = await insertUser(db);
  });

  describe("success", () => {
    it("moves the file to processing and emits file.uploaded once", async () => {
      const file = await pendingUpload();

      const completed = await service.completeUpload(owner.id, file.id);

      expect(completed).toMatchObject({ id: file.id, status: "processing", completedAt: clock.now() });
      expect(await outboxMessages()).toEqual([
        { topic: "file.uploaded", key: file.id, payload: { fileId: file.id, ownerId: owner.id } },
      ]);
      expect(disk.keys()).toEqual([file.stagingKey]);
    });

    it("returns the current file on a repeat call, without a second event", async () => {
      const file = await pendingUpload();
      await service.completeUpload(owner.id, file.id);

      const repeated = await service.completeUpload(owner.id, file.id);

      expect(repeated).toMatchObject({ id: file.id, status: "processing" });
      expect(await outboxMessages()).toHaveLength(1);
    });

    it("still accepts the upload at the end of the grace period", async () => {
      const file = await pendingUpload();
      clock.advance(UPLOAD_TTL_MS + UPLOAD_GRACE_MS);

      await expect(service.completeUpload(owner.id, file.id)).resolves.toMatchObject({
        status: "processing",
      });
    });
  });

  describe("failures", () => {
    it("answers FILE_UPLOAD_MISSING and keeps the file pending when nothing was uploaded", async () => {
      const file = await pendingUpload({ stage: false });

      expect(await errorCodeOf(service.completeUpload(owner.id, file.id))).toBe(
        "FILE_UPLOAD_MISSING",
      );
      expect(await repository.findById(file.id)).toMatchObject({ status: "pending" });
      expect(await outboxMessages()).toEqual([]);
    });

    it.each([
      ["size", { body: Buffer.concat([PDF, Buffer.from("x")]) }],
      ["type", { contentType: "image/png" }],
    ])("rejects a %s mismatch and removes the staging object", async (_label, staged) => {
      const file = await pendingUpload(staged);

      expect(await errorCodeOf(service.completeUpload(owner.id, file.id))).toBe(
        "FILE_UPLOAD_MISMATCH",
      );
      expect(await repository.findById(file.id)).toMatchObject({
        status: "rejected",
        rejectionReason: "upload_mismatch",
        stagingKey: null,
      });
      expect(disk.keys()).toEqual([]);
      expect(await outboxMessages()).toEqual([]);
    });

    it("answers FILE_UPLOAD_EXPIRED once the grace period has passed", async () => {
      const file = await pendingUpload();
      clock.advance(UPLOAD_TTL_MS + UPLOAD_GRACE_MS + 1);

      expect(await errorCodeOf(service.completeUpload(owner.id, file.id))).toBe(
        "FILE_UPLOAD_EXPIRED",
      );
      expect(await repository.findById(file.id)).toMatchObject({ status: "pending" });
    });

    it("answers NOT_FOUND for another owner's file", async () => {
      const file = await pendingUpload();

      expect(await errorCodeOf(service.completeUpload(otherOwner.id, file.id))).toBe("NOT_FOUND");
      expect(await repository.findById(file.id)).toMatchObject({ status: "pending" });
    });

    it("answers NOT_FOUND for an unknown file", async () => {
      expect(await errorCodeOf(service.completeUpload(owner.id, randomUUID()))).toBe("NOT_FOUND");
    });

    it.each(["rejected", "expired", "deleted"] as const)(
      "answers FILE_INVALID_STATE for a %s file",
      async (status) => {
        const file = await insertFile(db, owner.id, { status });

        expect(await errorCodeOf(service.completeUpload(owner.id, file.id))).toBe(
          "FILE_INVALID_STATE",
        );
      },
    );
  });

  describe("transactions", () => {
    it("writes no event and keeps the file pending when the transaction rolls back", async () => {
      const file = await pendingUpload();
      const add = events.add.bind(events);
      vi.spyOn(events, "add").mockImplementationOnce(async (...args) => {
        await add(...args);
        throw new Error("failure after the event was added");
      });

      await expect(service.completeUpload(owner.id, file.id)).rejects.toThrow(
        "failure after the event was added",
      );
      expect(await outboxMessages()).toEqual([]);
      expect(await repository.findById(file.id)).toMatchObject({ status: "pending" });
    });

    it("emits one event for two concurrent completes", async () => {
      const file = await pendingUpload();

      const results = await Promise.all([
        service.completeUpload(owner.id, file.id),
        service.completeUpload(owner.id, file.id),
      ]);

      expect(results.map((row) => row.status)).toEqual(["processing", "processing"]);
      expect(await outboxMessages()).toHaveLength(1);
    });
  });
});

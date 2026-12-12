import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import { InMemoryDisk } from "@nestjs/storage";
import { Test, type TestingModule } from "@nestjs/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AppException } from "@/core/errors/index.js";
import { DomainEvents, OutboxCoreModule } from "@/core/outbox/index.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { FakeClock } from "../../../../test/fakes/clock.js";
import { FakeQueueProducer } from "../../../../test/fakes/queue-producer.js";
import { TEST_STORAGE_CONFIG } from "../../../../test/fakes/storage-config.js";
import { insertFile, insertReadyFile, readyFields } from "../../../../test/factories/files.js";
import { insertUser } from "../../../../test/factories/users.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  testDatabaseModule,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { readyStorageKey } from "../domain/file-status.js";
import { FileProcessingService } from "../file-processing.service.js";
import { FilesMapper } from "../files.mapper.js";
import type { FilesQueue } from "../files.queue.js";
import { FilesRepository } from "../files.repository.js";
import { FilesService } from "../files.service.js";

const MiB = 1024 * 1024;
const DOWNLOAD_TTL_MS = 5 * 60 * 1000;
const PUBLIC_BASE_URL = TEST_STORAGE_CONFIG.buckets.public.baseUrl;

/** The error code a rejected promise carries, or a failure when it resolved. */
const errorCodeOf = async (promise: Promise<unknown>): Promise<string> => {
  const error = await promise.then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(AppException);
  return (error as AppException).code;
};

const readAll = async (stream: Readable): Promise<Buffer> =>
  Buffer.concat((await stream.toArray()) as Buffer[]);

describe("Files read and download", () => {
  let db: TestDatabase;
  let moduleRef: TestingModule;
  let events: DomainEvents;
  let repository: FilesRepository;
  let privateDisk: InMemoryDisk;
  let publicDisk: InMemoryDisk;
  let clock: FakeClock;
  let service: FilesService;
  let processing: FileProcessingService;
  let mapper: FilesMapper;
  let owner: UserRow;
  let otherOwner: UserRow;

  beforeAll(async () => {
    db = connectTestDatabase();
    repository = new FilesRepository(db);
    mapper = new FilesMapper(TEST_STORAGE_CONFIG);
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
    privateDisk = new InMemoryDisk({
      signedUrls: { baseUrl: "https://api.example.test/storage", keys: ["k".repeat(32)] },
    });
    publicDisk = new InMemoryDisk();
    clock = new FakeClock();
    service = new FilesService(
      db,
      repository,
      privateDisk,
      clock,
      TEST_STORAGE_CONFIG,
      { ownerQuotaBytes: 1024 * MiB, maxPendingUploads: 20 },
      events,
    );
    processing = new FileProcessingService(
      db,
      repository,
      privateDisk,
      publicDisk,
      clock,
      new FakeQueueProducer<FilesQueue>().asProducer(),
    );
    owner = await insertUser(db);
    otherOwner = await insertUser(db);
  });

  describe("getFile", () => {
    it("shows a polled file moving from processing to ready with its final fields", async () => {
      const file = await insertFile(db, owner.id, { status: "processing" });

      expect(mapper.toFileResponse(await service.getFile(owner.id, file.id))).toMatchObject({
        id: file.id,
        status: "processing",
        contentType: null,
        sizeBytes: null,
        readyAt: null,
      });

      const ready = readyFields(owner.id, file.id);
      await repository.updateStatus(db, file.id, ["processing"], {
        ...ready,
        readyAt: clock.now(),
      });

      expect(mapper.toFileResponse(await service.getFile(owner.id, file.id))).toEqual({
        id: file.id,
        purpose: "receipt",
        status: "ready",
        originalName: "fuel.pdf",
        contentType: ready.contentType,
        sizeBytes: ready.sizeBytes,
        width: null,
        height: null,
        url: null,
        rejectionReason: null,
        createdAt: file.createdAt.toISOString(),
        readyAt: clock.now().toISOString(),
      });
    });

    it("answers NOT_FOUND for another owner's file", async () => {
      const file = await insertReadyFile(db, owner.id);
      expect(await errorCodeOf(service.getFile(otherOwner.id, file.id))).toBe("NOT_FOUND");
    });

    it("answers NOT_FOUND for an unknown file", async () => {
      expect(await errorCodeOf(service.getFile(owner.id, randomUUID()))).toBe("NOT_FOUND");
    });
  });

  describe("url in the file response", () => {
    it("is the CDN URL of a ready public file", async () => {
      const file = await insertReadyFile(db, owner.id, "avatar");
      expect(mapper.toFileResponse(file).url).toBe(`${PUBLIC_BASE_URL}/avatar/${file.id}.webp`);
    });

    it("is null for a ready private file", async () => {
      const file = await insertReadyFile(db, owner.id, "receipt");
      expect(mapper.toFileResponse(file).url).toBeNull();
    });

    it("is null for a public file that isn't ready", async () => {
      const file = await insertFile(db, owner.id, {
        purpose: "avatar",
        visibility: "public",
        status: "processing",
      });
      expect(mapper.toFileResponse(file).url).toBeNull();
    });
  });

  describe("createDownloadUrl", () => {
    it("signs a GET for the stored object, inline by default, valid for 5 minutes", async () => {
      const file = await insertReadyFile(db, owner.id, "receipt");

      const download = await service.createDownloadUrl(owner.id, file.id);

      expect(download.expiresAt).toEqual(new Date(clock.now().getTime() + DOWNLOAD_TTL_MS));
      const claims = privateDisk.verifySignedUrl(download.url, "GET");
      expect(claims).toMatchObject({ key: file.storageKey, method: "GET" });
      expect(claims.contentDisposition).toMatch(/^inline;/);
      expect(claims.contentDisposition).toContain('filename="fuel.pdf"');
      // The disk signs against the real clock: the URL lives about as long as expiresAt says.
      expect(Math.abs(claims.expiresAt.getTime() - (Date.now() + DOWNLOAD_TTL_MS))).toBeLessThan(
        5_000,
      );
    });

    it("signs an attachment download when asked", async () => {
      const file = await insertReadyFile(db, owner.id, "receipt", { originalName: "scan 01.pdf" });

      const { url } = await service.createDownloadUrl(owner.id, file.id, {
        disposition: "attachment",
      });

      const { contentDisposition } = privateDisk.verifySignedUrl(url, "GET");
      expect(contentDisposition).toMatch(/^attachment;/);
      expect(contentDisposition).toContain('filename="scan 01.pdf"');
    });

    it("answers FILE_IS_PUBLIC for a public file", async () => {
      const file = await insertReadyFile(db, owner.id, "avatar");
      expect(await errorCodeOf(service.createDownloadUrl(owner.id, file.id))).toBe(
        "FILE_IS_PUBLIC",
      );
    });

    it.each(["pending", "processing", "rejected"] as const)(
      "answers FILE_NOT_READY for a %s file",
      async (status) => {
        const file = await insertFile(db, owner.id, { status });
        expect(await errorCodeOf(service.createDownloadUrl(owner.id, file.id))).toBe(
          "FILE_NOT_READY",
        );
      },
    );

    it("answers NOT_FOUND for another owner's file", async () => {
      const file = await insertReadyFile(db, owner.id, "receipt");
      expect(await errorCodeOf(service.createDownloadUrl(otherOwner.id, file.id))).toBe(
        "NOT_FOUND",
      );
    });

    it("answers NOT_FOUND for an unknown file", async () => {
      expect(await errorCodeOf(service.createDownloadUrl(owner.id, randomUUID()))).toBe(
        "NOT_FOUND",
      );
    });
  });

  describe("publicUrlFor", () => {
    it("returns the CDN URL of a ready public file", async () => {
      const file = await insertReadyFile(db, owner.id, "logo");
      await expect(service.publicUrlFor(owner.id, file.id)).resolves.toBe(
        `${PUBLIC_BASE_URL}/logo/${file.id}.webp`,
      );
    });

    it("returns null for a private file", async () => {
      const file = await insertReadyFile(db, owner.id, "receipt");
      await expect(service.publicUrlFor(owner.id, file.id)).resolves.toBeNull();
    });

    it("returns null for a public file that isn't ready", async () => {
      const file = await insertFile(db, owner.id, {
        purpose: "logo",
        visibility: "public",
        status: "processing",
      });
      await expect(service.publicUrlFor(owner.id, file.id)).resolves.toBeNull();
    });

    it("answers NOT_FOUND for another owner's file", async () => {
      const file = await insertReadyFile(db, owner.id, "avatar");
      expect(await errorCodeOf(service.publicUrlFor(otherOwner.id, file.id))).toBe("NOT_FOUND");
    });
  });

  describe("openReadStream", () => {
    const bytes = Buffer.from("stored bytes");

    it("reads a public file from the public disk", async () => {
      const file = await insertReadyFile(db, owner.id, "avatar");
      await publicDisk.put(readyStorageKey(file), bytes);

      expect(await readAll(await processing.openReadStream(file.id))).toEqual(bytes);
      expect(privateDisk.keys()).toEqual([]);
    });

    it("reads a private file from the private disk", async () => {
      const file = await insertReadyFile(db, owner.id, "receipt");
      await privateDisk.put(readyStorageKey(file), bytes);

      expect(await readAll(await processing.openReadStream(file.id))).toEqual(bytes);
      expect(publicDisk.keys()).toEqual([]);
    });

    it("answers FILE_NOT_READY for a file still processing", async () => {
      const file = await insertFile(db, owner.id, { status: "processing" });
      expect(await errorCodeOf(processing.openReadStream(file.id))).toBe("FILE_NOT_READY");
    });

    it("answers NOT_FOUND for an unknown file", async () => {
      expect(await errorCodeOf(processing.openReadStream(randomUUID()))).toBe("NOT_FOUND");
    });
  });
});

import { randomUUID } from "node:crypto";
import { Logger } from "@nestjs/common";
import { InMemoryDisk, StorageServiceError } from "@nestjs/storage";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { privateKey, publicKey } from "@/core/storage/index.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { FakeClock } from "../../../../test/fakes/clock.js";
import { FakeQueueProducer } from "../../../../test/fakes/queue-producer.js";
import { buildPendingFile, insertFile, insertReadyFile } from "../../../../test/factories/files.js";
import { insertUser } from "../../../../test/factories/users.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { MAINTENANCE_BATCH_SIZE } from "../domain/maintenance.js";
import { FileProcessingService } from "../file-processing.service.js";
import type { FilesQueue } from "../files.queue.js";
import { FilesRepository } from "../files.repository.js";
import { type FileRow, files } from "../files.tables.js";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

const storageOutage = () =>
  new StorageServiceError({ operation: "delete", code: "Timeout", message: "R2 unreachable" });

describe("FileProcessingService maintenance jobs", () => {
  let db: TestDatabase;
  let repository: FilesRepository;
  let privateDisk: InMemoryDisk;
  let publicDisk: InMemoryDisk;
  let clock: FakeClock;
  let producer: FakeQueueProducer<FilesQueue>;
  let service: FileProcessingService;
  let owner: UserRow;

  /** `ms` before the fake clock's now. */
  const ago = (ms: number) => new Date(clock.now().getTime() - ms);

  const reload = async (fileId: string): Promise<FileRow> => {
    const row = await repository.findById(fileId);
    if (!row) throw new Error(`File ${fileId} is gone`);
    return row;
  };

  /** A `pending` upload whose staging object is in the private bucket. */
  const stagedPending = async (uploadExpiresAt: Date): Promise<FileRow> => {
    const file = await insertFile(db, owner.id, { uploadExpiresAt });
    await privateDisk.put(file.stagingKey ?? "", Buffer.from("%PDF-"), {
      contentType: "application/pdf",
    });
    return file;
  };

  const stuckFile = (updatedAt: Date, overrides: Parameters<typeof insertFile>[2] = {}) =>
    insertFile(db, owner.id, {
      status: "processing",
      updatedAt,
      completedAt: updatedAt,
      ...overrides,
    });

  const stuckSystemFile = (updatedAt: Date) =>
    stuckFile(updatedAt, {
      source: "system",
      purpose: "invoice_pdf",
      stagingKey: null,
      uploadExpiresAt: null,
      completedAt: null,
    });

  const deletedFile = (
    purpose: "avatar" | "receipt",
    deletedAt: Date,
    overrides: Parameters<typeof insertFile>[2] = {},
  ) => insertReadyFile(db, owner.id, purpose, { status: "deleted", deletedAt, ...overrides });

  /** Runs `between` after the finder's select and before the job acts on the rows it returned. */
  const raceAfterSelect = <K extends "findExpiredPending" | "findStuckProcessing" | "findOrphans">(
    finder: K,
    between: () => Promise<unknown>,
  ) => {
    const original = repository[finder].bind(repository) as (
      ...args: unknown[]
    ) => Promise<FileRow[]>;
    vi.spyOn(repository, finder).mockImplementationOnce((async (...args: unknown[]) => {
      const rows = await original(...args);
      await between();
      return rows;
    }) as never);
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
    producer = new FakeQueueProducer<FilesQueue>();
    service = new FileProcessingService(
      db,
      repository,
      privateDisk,
      publicDisk,
      clock,
      producer.asProducer(),
    );
    owner = await insertUser(db);
  });

  describe("expirePending", () => {
    it("expires uploads just past the window plus grace, and deletes their staging objects", async () => {
      const expired = await stagedPending(ago(HOUR_MS + 1));
      const atGrace = await stagedPending(ago(HOUR_MS));
      const processing = await insertFile(db, owner.id, {
        status: "processing",
        uploadExpiresAt: ago(2 * HOUR_MS),
      });

      expect(await service.expirePending()).toBe(1);

      expect(await reload(expired.id)).toMatchObject({ status: "expired", stagingKey: null });
      expect(await reload(atGrace.id)).toMatchObject({
        status: "pending",
        stagingKey: atGrace.stagingKey,
      });
      expect(await reload(processing.id)).toMatchObject({ status: "processing" });
      expect(privateDisk.keys()).toEqual([atGrace.stagingKey]);
    });

    it("expires a row whose staging object was never uploaded", async () => {
      const file = await insertFile(db, owner.id, { uploadExpiresAt: ago(2 * HOUR_MS) });

      expect(await service.expirePending()).toBe(1);

      expect(await reload(file.id)).toMatchObject({ status: "expired", stagingKey: null });
    });

    it("does nothing on a second run", async () => {
      const file = await stagedPending(ago(2 * HOUR_MS));
      await service.expirePending();
      const after = await reload(file.id);

      expect(await service.expirePending()).toBe(0);

      expect(await reload(file.id)).toEqual(after);
    });

    it("keeps an upload the client completed after the select, with its staging object", async () => {
      const file = await stagedPending(ago(2 * HOUR_MS));
      raceAfterSelect("findExpiredPending", () =>
        repository.updateStatus(db, file.id, ["pending"], { status: "processing" }),
      );

      expect(await service.expirePending()).toBe(0);

      expect(await reload(file.id)).toMatchObject({
        status: "processing",
        stagingKey: file.stagingKey,
      });
      expect(privateDisk.keys()).toEqual([file.stagingKey]);
    });

    it("does nothing once its signal has aborted", async () => {
      const file = await stagedPending(ago(2 * HOUR_MS));

      expect(await service.expirePending(AbortSignal.abort())).toBe(0);

      expect(await reload(file.id)).toMatchObject({ status: "pending" });
    });
  });

  describe("reconcileProcessing", () => {
    it("re-adds one process-file job per upload stuck just past 30 minutes", async () => {
      const stuck = await stuckFile(ago(30 * MINUTE_MS + 1));
      const atCutoff = await stuckFile(ago(30 * MINUTE_MS));
      await insertReadyFile(db, owner.id, "receipt", { updatedAt: ago(2 * HOUR_MS) });

      expect(await service.reconcileProcessing()).toEqual({ reenqueued: 1, failed: 0 });

      expect([...producer.jobs]).toEqual([
        [`process-file-${stuck.id}`, { name: "process-file", data: { fileId: stuck.id } }],
      ]);
      expect(await reload(stuck.id)).toMatchObject({ status: "processing" });
      expect(await reload(atCutoff.id)).toMatchObject({ status: "processing" });
    });

    it("adds no second job when it runs again", async () => {
      const stuck = await stuckFile(ago(HOUR_MS));

      await service.reconcileProcessing();
      await service.reconcileProcessing();

      expect([...producer.jobs.keys()]).toEqual([`process-file-${stuck.id}`]);
    });

    it("rejects a stuck system file and deletes the object it may have written", async () => {
      const file = await stuckSystemFile(ago(HOUR_MS));
      const key = privateKey(owner.id, "invoice_pdf", file.id);
      await privateDisk.put(key, Buffer.from("%PDF-"), { contentType: "application/pdf" });

      expect(await service.reconcileProcessing()).toEqual({ reenqueued: 0, failed: 1 });

      expect(await reload(file.id)).toMatchObject({
        status: "rejected",
        rejectionReason: "processing_failed",
      });
      expect(privateDisk.keys()).toEqual([]);
      expect(producer.jobs.size).toBe(0);
      expect(await service.reconcileProcessing()).toEqual({ reenqueued: 0, failed: 0 });
    });

    it("keeps a system file the worker stored after the select, with its object", async () => {
      const file = await stuckSystemFile(ago(HOUR_MS));
      const key = privateKey(owner.id, "invoice_pdf", file.id);
      raceAfterSelect("findStuckProcessing", async () => {
        await privateDisk.put(key, Buffer.from("%PDF-"), { contentType: "application/pdf" });
        await repository.updateStatus(db, file.id, ["processing"], {
          status: "ready",
          storageKey: key,
          contentType: "application/pdf",
          sizeBytes: 5,
          checksumSha256: "a".repeat(64),
          readyAt: clock.now(),
        });
      });

      expect(await service.reconcileProcessing()).toEqual({ reenqueued: 0, failed: 0 });

      expect(await reload(file.id)).toMatchObject({ status: "ready", storageKey: key });
      expect(privateDisk.keys()).toEqual([key]);
    });

    it("warns about an upload that was most likely reconciled before", async () => {
      const warn = vi.spyOn(Logger.prototype, "warn");
      const repeated = await stuckFile(ago(HOUR_MS), { completedAt: ago(HOUR_MS + 1) });
      const first = await stuckFile(ago(HOUR_MS), { completedAt: ago(HOUR_MS) });

      await service.reconcileProcessing();

      const warnings = warn.mock.calls.map(([message]) => String(message));
      expect(warnings.filter((message) => message.includes(repeated.id))).toHaveLength(1);
      expect(warnings.some((message) => message.includes(first.id))).toBe(false);
    });

    it("pages past a full batch of uploads it leaves processing", async () => {
      const count = MAINTENANCE_BATCH_SIZE + 1;
      await db.insert(files).values(
        Array.from({ length: count }, () => ({
          ...buildPendingFile(owner.id),
          source: "upload" as const,
          status: "processing" as const,
          updatedAt: ago(HOUR_MS),
        })),
      );

      expect(await service.reconcileProcessing()).toEqual({ reenqueued: count, failed: 0 });
      expect(producer.jobs.size).toBe(count);
    });
  });

  describe("cleanupOrphans", () => {
    it("deletes unattached files ready just over 24 hours ago, uploads and system PDFs alike", async () => {
      const upload = await insertReadyFile(db, owner.id, "receipt", { readyAt: ago(DAY_MS + 1) });
      const systemPdf = await insertReadyFile(db, owner.id, "invoice_pdf", {
        source: "system",
        readyAt: ago(DAY_MS + 1),
      });
      const atCutoff = await insertReadyFile(db, owner.id, "receipt", { readyAt: ago(DAY_MS) });
      const attached = await insertReadyFile(db, owner.id, "receipt", {
        readyAt: ago(2 * DAY_MS),
        attachedToType: "expense",
        attachedToId: randomUUID(),
        attachedAt: ago(2 * DAY_MS),
      });

      expect(await service.cleanupOrphans()).toBe(2);

      for (const file of [upload, systemPdf]) {
        expect(await reload(file.id)).toMatchObject({ status: "deleted", deletedAt: clock.now() });
      }
      expect(await reload(atCutoff.id)).toMatchObject({ status: "ready", deletedAt: null });
      expect(await reload(attached.id)).toMatchObject({ status: "ready", deletedAt: null });
    });

    it("does nothing on a second run", async () => {
      const file = await insertReadyFile(db, owner.id, "receipt", { readyAt: ago(2 * DAY_MS) });
      await service.cleanupOrphans();
      const after = await reload(file.id);

      expect(await service.cleanupOrphans()).toBe(0);

      expect(await reload(file.id)).toEqual(after);
    });

    it("keeps an orphan claimed between the select and the delete", async () => {
      const file = await insertReadyFile(db, owner.id, "receipt", { readyAt: ago(2 * DAY_MS) });
      const ref = { type: "expense", id: randomUUID() };
      raceAfterSelect("findOrphans", () =>
        repository.claimForOwner(db, owner.id, file.id, "receipt", ref, clock.now()),
      );

      expect(await service.cleanupOrphans()).toBe(0);

      expect(await reload(file.id)).toMatchObject({
        status: "ready",
        attachedToType: ref.type,
        attachedToId: ref.id,
        deletedAt: null,
      });
    });
  });

  describe("purgeDeleted", () => {
    it("purges files deleted just over 7 days ago, not those at the cut-off", async () => {
      const due = await deletedFile("receipt", ago(7 * DAY_MS + 1));
      const atCutoff = await deletedFile("receipt", ago(7 * DAY_MS));
      for (const file of [due, atCutoff]) {
        await privateDisk.put(file.storageKey ?? "", Buffer.from("%PDF-"));
      }

      expect(await service.purgeDeleted()).toBe(1);

      expect(await reload(due.id)).toMatchObject({ status: "deleted", purgedAt: clock.now() });
      expect(await reload(atCutoff.id)).toMatchObject({ status: "deleted", purgedAt: null });
      expect(privateDisk.keys()).toEqual([atCutoff.storageKey]);
    });

    it("deletes a public file's object from the public disk only", async () => {
      const file = await deletedFile("avatar", ago(8 * DAY_MS));
      const key = publicKey("avatar", file.id);
      await publicDisk.put(key, Buffer.from("webp"));
      // Same key in the other bucket: it must be left alone.
      await privateDisk.put(key, Buffer.from("decoy"));

      expect(await service.purgeDeleted()).toBe(1);

      expect(publicDisk.keys()).toEqual([]);
      expect(privateDisk.keys()).toEqual([key]);
    });

    it("deletes a private file's object and any staging object from the private disk", async () => {
      const file = await deletedFile("receipt", ago(8 * DAY_MS));
      const stagingKey = `staging/${owner.id}/${file.id}`;
      await repository.updateStatus(db, file.id, ["deleted"], { status: "deleted", stagingKey });
      const key = privateKey(owner.id, "receipt", file.id);
      await privateDisk.put(key, Buffer.from("%PDF-"));
      await privateDisk.put(stagingKey, Buffer.from("%PDF-"));
      await publicDisk.put(key, Buffer.from("decoy"));

      expect(await service.purgeDeleted()).toBe(1);

      expect(privateDisk.keys()).toEqual([]);
      expect(publicDisk.keys()).toEqual([key]);
      expect(await reload(file.id)).toMatchObject({ purgedAt: clock.now() });
    });

    it("does nothing on a second run", async () => {
      const file = await deletedFile("receipt", ago(8 * DAY_MS));
      await service.purgeDeleted();
      const after = await reload(file.id);
      const remove = vi.spyOn(privateDisk, "delete");

      expect(await service.purgeDeleted()).toBe(0);

      expect(await reload(file.id)).toEqual(after);
      expect(remove).not.toHaveBeenCalled();
    });

    it("throws for a retry and leaves the row unpurged when storage fails", async () => {
      const file = await deletedFile("receipt", ago(8 * DAY_MS));
      vi.spyOn(privateDisk, "delete").mockRejectedValue(storageOutage());

      await expect(service.purgeDeleted()).rejects.toBeInstanceOf(StorageServiceError);

      expect(await reload(file.id)).toMatchObject({ status: "deleted", purgedAt: null });
    });
  });
});

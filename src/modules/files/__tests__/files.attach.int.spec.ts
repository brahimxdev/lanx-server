import { randomUUID } from "node:crypto";
import { InMemoryDisk } from "@nestjs/storage";
import { Test, type TestingModule } from "@nestjs/testing";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AppException } from "@/core/errors/index.js";
import { DomainEvents, OutboxCoreModule } from "@/core/outbox/index.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { FakeClock } from "../../../../test/fakes/clock.js";
import { TEST_STORAGE_CONFIG } from "../../../../test/fakes/storage-config.js";
import { insertFile, insertReadyFile } from "../../../../test/factories/files.js";
import { insertUser } from "../../../../test/factories/users.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  testDatabaseModule,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { type FileAttachmentRef, FilesRepository } from "../files.repository.js";
import { FilesService } from "../files.service.js";
import type { FileRow } from "../files.tables.js";

const MiB = 1024 * 1024;

/** The error code a rejected promise carries, or a failure when it resolved. */
const errorCodeOf = async (promise: Promise<unknown>): Promise<string> => {
  const error = await promise.then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(AppException);
  return (error as AppException).code;
};

class Rollback extends Error {}

describe("Files attach, release and delete", () => {
  let db: TestDatabase;
  let moduleRef: TestingModule;
  let repository: FilesRepository;
  let clock: FakeClock;
  let service: FilesService;
  let owner: UserRow;
  let otherOwner: UserRow;

  const expenseRef = (): FileAttachmentRef => ({ type: "expense", id: randomUUID() });

  const attachedTo = (ref: FileAttachmentRef, at: Date) => ({
    attachedToType: ref.type,
    attachedToId: ref.id,
    attachedAt: at,
  });

  const reload = async (file: FileRow): Promise<FileRow> => {
    const row = await repository.findById(file.id);
    if (!row) throw new Error(`File ${file.id} disappeared`);
    return row;
  };

  const claim = (file: FileRow, ref: FileAttachmentRef, ownerId = owner.id) =>
    db.transaction((tx) =>
      service.claim(tx, { ownerId, fileId: file.id, purpose: file.purpose, ref }),
    );

  const release = (file: FileRow, ownerId = owner.id) =>
    db.transaction((tx) => service.release(tx, { ownerId, fileId: file.id }));

  beforeAll(async () => {
    db = connectTestDatabase();
    repository = new FilesRepository(db);
    moduleRef = await Test.createTestingModule({
      imports: [testDatabaseModule(db), OutboxCoreModule.forRoot("api")],
    }).compile();
  });

  afterAll(async () => {
    await moduleRef.close();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    clock = new FakeClock();
    service = new FilesService(
      db,
      repository,
      new InMemoryDisk(),
      clock,
      TEST_STORAGE_CONFIG,
      { ownerQuotaBytes: 1024 * MiB, maxPendingUploads: 20 },
      moduleRef.get(DomainEvents),
    );
    owner = await insertUser(db);
    otherOwner = await insertUser(db);
  });

  describe("claim", () => {
    it("attaches a ready file to the record", async () => {
      const file = await insertReadyFile(db, owner.id, "receipt");
      const ref = expenseRef();

      await claim(file, ref);

      expect(await reload(file)).toMatchObject({
        status: "ready",
        ...attachedTo(ref, clock.now()),
      });
    });

    it("is a no-op when claimed again for the same record", async () => {
      const file = await insertReadyFile(db, owner.id, "receipt");
      const ref = expenseRef();
      await claim(file, ref);
      const firstClaimAt = clock.now();

      clock.advance(60_000);
      await claim(file, ref);

      expect(await reload(file)).toMatchObject(attachedTo(ref, firstClaimAt));
    });

    it("answers FILE_ALREADY_ATTACHED for a file attached to another record", async () => {
      const file = await insertReadyFile(db, owner.id, "receipt");
      const first = expenseRef();
      await claim(file, first);

      expect(await errorCodeOf(claim(file, expenseRef()))).toBe("FILE_ALREADY_ATTACHED");
      expect(await reload(file)).toMatchObject(attachedTo(first, clock.now()));
    });

    it("answers FILE_PURPOSE_MISMATCH for a file of another purpose", async () => {
      const file = await insertReadyFile(db, owner.id, "logo");

      const result = db.transaction((tx) =>
        service.claim(tx, {
          ownerId: owner.id,
          fileId: file.id,
          purpose: "avatar",
          ref: { type: "user_avatar", id: owner.id },
        }),
      );

      expect(await errorCodeOf(result)).toBe("FILE_PURPOSE_MISMATCH");
      expect(await reload(file)).toMatchObject({ attachedToId: null });
    });

    it.each(["pending", "processing", "rejected", "deleted"] as const)(
      "answers FILE_NOT_READY for a %s file",
      async (status) => {
        const file = await insertFile(db, owner.id, { status });
        expect(await errorCodeOf(claim(file, expenseRef()))).toBe("FILE_NOT_READY");
        expect(await reload(file)).toMatchObject({ status, attachedToId: null });
      },
    );

    it("attaches a system file like an upload", async () => {
      const file = await insertReadyFile(db, owner.id, "invoice_pdf", { source: "system" });
      const ref = { type: "invoice", id: randomUUID() };

      await claim(file, ref);

      expect(await reload(file)).toMatchObject(attachedTo(ref, clock.now()));
    });

    it("leaves the file unattached when the caller's transaction rolls back", async () => {
      const file = await insertReadyFile(db, owner.id, "receipt");

      await expect(
        db.transaction(async (tx) => {
          await service.claim(tx, {
            ownerId: owner.id,
            fileId: file.id,
            purpose: "receipt",
            ref: expenseRef(),
          });
          throw new Rollback();
        }),
      ).rejects.toThrow(Rollback);

      expect(await reload(file)).toMatchObject({
        attachedToType: null,
        attachedToId: null,
        attachedAt: null,
      });
    });

    it("lets exactly one of two concurrent claims for different records win", async () => {
      const file = await insertReadyFile(db, owner.id, "receipt");
      const refs = [expenseRef(), expenseRef()] as const;

      // Each claim holds its row lock for a moment, so the other waits, then re-checks the row.
      const claimAndHold = (ref: FileAttachmentRef) =>
        db.transaction(async (tx) => {
          await service.claim(tx, {
            ownerId: owner.id,
            fileId: file.id,
            purpose: "receipt",
            ref,
          });
          await tx.execute(sql`select pg_sleep(0.1)`);
        });

      const results = await Promise.allSettled(refs.map(claimAndHold));

      const winners = results.flatMap((result, index) =>
        result.status === "fulfilled" ? [refs[index]!] : [],
      );
      expect(winners).toHaveLength(1);
      const loser = results.find((result) => result.status === "rejected");
      expect(loser?.reason).toMatchObject({ code: "FILE_ALREADY_ATTACHED" });
      expect(await reload(file)).toMatchObject(attachedTo(winners[0]!, clock.now()));
    });
  });

  describe("release", () => {
    it("deletes a ready file and keeps its attachment for the record", async () => {
      const ref = expenseRef();
      const file = await insertReadyFile(db, owner.id, "receipt", attachedTo(ref, clock.now()));

      clock.advance(60_000);
      await release(file);

      expect(await reload(file)).toMatchObject({
        status: "deleted",
        deletedAt: clock.now(),
        ...attachedTo(ref, file.attachedAt!),
      });
    });

    it("is a no-op for a file that's already deleted", async () => {
      const file = await insertReadyFile(db, owner.id, "receipt");
      await release(file);
      const deletedAt = clock.now();

      clock.advance(60_000);
      await release(file);

      expect(await reload(file)).toMatchObject({ status: "deleted", deletedAt });
    });

    it.each(["pending", "processing"] as const)(
      "answers FILE_INVALID_STATE for a %s file",
      async (status) => {
        const file = await insertFile(db, owner.id, { status });
        expect(await errorCodeOf(release(file))).toBe("FILE_INVALID_STATE");
        expect(await reload(file)).toMatchObject({ status, deletedAt: null });
      },
    );

    it("keeps the file ready when the caller's transaction rolls back", async () => {
      const file = await insertReadyFile(db, owner.id, "receipt");

      await expect(
        db.transaction(async (tx) => {
          await service.release(tx, { ownerId: owner.id, fileId: file.id });
          throw new Rollback();
        }),
      ).rejects.toThrow(Rollback);

      expect(await reload(file)).toMatchObject({ status: "ready", deletedAt: null });
    });
  });

  describe("replace pattern", () => {
    it("attaches the new file and deletes the old one in one transaction", async () => {
      const ref = { type: "user_avatar", id: owner.id };
      const previous = await insertReadyFile(db, owner.id, "avatar", attachedTo(ref, clock.now()));
      const next = await insertReadyFile(db, owner.id, "avatar");

      clock.advance(60_000);
      await db.transaction(async (tx) => {
        await service.claim(tx, { ownerId: owner.id, fileId: next.id, purpose: "avatar", ref });
        await service.release(tx, { ownerId: owner.id, fileId: previous.id });
      });

      expect(await reload(next)).toMatchObject({
        status: "ready",
        ...attachedTo(ref, clock.now()),
      });
      expect(await reload(previous)).toMatchObject({ status: "deleted", deletedAt: clock.now() });
    });
  });

  describe("deleteFile", () => {
    it("deletes a ready, unattached file", async () => {
      const file = await insertReadyFile(db, owner.id, "receipt");

      await service.deleteFile(owner.id, file.id);

      expect(await reload(file)).toMatchObject({ status: "deleted", deletedAt: clock.now() });
    });

    it("answers FILE_ATTACHED for an attached file and leaves it ready", async () => {
      const file = await insertReadyFile(
        db,
        owner.id,
        "receipt",
        attachedTo(expenseRef(), clock.now()),
      );

      expect(await errorCodeOf(service.deleteFile(owner.id, file.id))).toBe("FILE_ATTACHED");
      expect(await reload(file)).toMatchObject({ status: "ready", deletedAt: null });
    });

    it("succeeds again for a file that's already deleted", async () => {
      const file = await insertReadyFile(db, owner.id, "receipt");
      await service.deleteFile(owner.id, file.id);

      await expect(service.deleteFile(owner.id, file.id)).resolves.toBeUndefined();
    });

    it.each(["pending", "processing", "rejected", "expired"] as const)(
      "answers FILE_INVALID_STATE for a %s file",
      async (status) => {
        const file = await insertFile(db, owner.id, { status });
        expect(await errorCodeOf(service.deleteFile(owner.id, file.id))).toBe("FILE_INVALID_STATE");
        expect(await reload(file)).toMatchObject({ status });
      },
    );
  });

  describe("ownership isolation", () => {
    it("answers NOT_FOUND to another owner on claim and leaves the file unattached", async () => {
      const file = await insertReadyFile(db, owner.id, "receipt");

      expect(await errorCodeOf(claim(file, expenseRef(), otherOwner.id))).toBe("NOT_FOUND");
      expect(await reload(file)).toMatchObject({ attachedToId: null });
    });

    it("answers NOT_FOUND to another owner on release and keeps the file ready", async () => {
      const file = await insertReadyFile(db, owner.id, "receipt");

      expect(await errorCodeOf(release(file, otherOwner.id))).toBe("NOT_FOUND");
      expect(await reload(file)).toMatchObject({ status: "ready" });
    });

    it("answers NOT_FOUND to another owner on delete and keeps the file ready", async () => {
      const file = await insertReadyFile(db, owner.id, "receipt");

      expect(await errorCodeOf(service.deleteFile(otherOwner.id, file.id))).toBe("NOT_FOUND");
      expect(await reload(file)).toMatchObject({ status: "ready" });
    });

    it("answers NOT_FOUND for an unknown file", async () => {
      const unknown = { id: randomUUID(), purpose: "receipt" } as FileRow;

      expect(await errorCodeOf(claim(unknown, expenseRef()))).toBe("NOT_FOUND");
      expect(await errorCodeOf(release(unknown))).toBe("NOT_FOUND");
      expect(await errorCodeOf(service.deleteFile(owner.id, unknown.id))).toBe("NOT_FOUND");
    });
  });
});

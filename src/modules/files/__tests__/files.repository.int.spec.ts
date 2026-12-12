import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getPgError, PgErrorCode } from "@/core/database/errors/pg-errors.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { buildPendingFile, insertFile, readyFields } from "../../../../test/factories/files.js";
import { insertUser } from "../../../../test/factories/users.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { FilesRepository } from "../files.repository.js";

const MINUTE_MS = 60_000;
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * MINUTE_MS);

const expectConstraintViolation = async (promise: Promise<unknown>, constraint: string) => {
  const err = await promise.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(err, `expected ${constraint} to reject the write`).toBeDefined();
  expect(getPgError(err)).toMatchObject({ code: PgErrorCode.CheckViolation, constraint });
};

describe("FilesRepository", () => {
  let db: TestDatabase;
  let repository: FilesRepository;
  let ownerA: UserRow;
  let ownerB: UserRow;

  beforeAll(() => {
    db = connectTestDatabase();
    repository = new FilesRepository(db);
  });

  afterAll(async () => {
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    ownerA = await insertUser(db);
    ownerB = await insertUser(db);
  });

  describe("newId + insertPending", () => {
    it("inserts a pending upload under a Postgres-generated UUIDv7", async () => {
      const id = await repository.newId();
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

      const row = await repository.insertPending(db, buildPendingFile(ownerA.id, { id }));

      expect(row).toMatchObject({
        id,
        ownerId: ownerA.id,
        status: "pending",
        source: "upload",
        visibility: "private",
        stagingKey: `staging/${ownerA.id}/${id}`,
        storageKey: null,
        attachedToId: null,
        deletedAt: null,
      });
      expect(row.createdAt).toBeInstanceOf(Date);
    });

    it("refuses an owner that doesn't exist", async () => {
      const err = await repository
        .insertPending(db, buildPendingFile("0193b3f4-0000-7000-8000-000000000000"))
        .catch((error: unknown) => error);
      expect(getPgError(err)?.code).toBe(PgErrorCode.ForeignKeyViolation);
    });
  });

  describe("ownership isolation", () => {
    it("never lets owner B read owner A's file", async () => {
      const file = await insertFile(db, ownerA.id);

      expect(await repository.findByIdForOwner(ownerB.id, file.id)).toBeNull();
      expect(await repository.findByIdForOwner(ownerA.id, file.id)).toMatchObject({ id: file.id });
    });

    it("lets system code read any file by id", async () => {
      const file = await insertFile(db, ownerA.id);
      expect(await repository.findById(file.id)).toMatchObject({ id: file.id });
      expect(await repository.findById("0193b3f4-0000-7000-8000-000000000000")).toBeNull();
    });

    it("counts and sums only the owner's own files", async () => {
      await insertFile(db, ownerA.id, { declaredSizeBytes: 100 });
      await insertFile(db, ownerB.id, { declaredSizeBytes: 900 });

      expect(await repository.countPendingForOwner(ownerA.id)).toBe(1);
      expect(await repository.sumQuotaBytesForOwner(ownerA.id)).toBe(100);
    });
  });

  describe("updateStatus", () => {
    it("updates a row in an allowed from-state and bumps updated_at", async () => {
      const file = await insertFile(db, ownerA.id, { updatedAt: minutesAgo(5) });
      const completedAt = new Date();

      const row = await repository.updateStatus(db, file.id, ["pending"], {
        status: "processing",
        completedAt,
      });

      expect(row).toMatchObject({ id: file.id, status: "processing", completedAt });
      expect(row!.updatedAt.getTime()).toBeGreaterThan(file.updatedAt.getTime());
    });

    it("returns null when the row isn't in an allowed from-state", async () => {
      const file = await insertFile(db, ownerA.id);

      const row = await repository.updateStatus(db, file.id, ["processing"], {
        status: "rejected",
        rejectionReason: "corrupt",
      });

      expect(row).toBeNull();
      expect(await repository.findById(file.id)).toMatchObject({ status: "pending" });
    });

    it("returns null for a missing row", async () => {
      const row = await repository.updateStatus(
        db,
        "0193b3f4-0000-7000-8000-000000000000",
        ["pending"],
        { status: "processing" },
      );
      expect(row).toBeNull();
    });

    it("lets exactly one of two concurrent updates win", async () => {
      const file = await insertFile(db, ownerA.id);

      // Each update runs in its own transaction on its own connection and holds its row
      // lock for a moment, so the second one waits and then re-checks the status.
      const transition = (patch: Parameters<FilesRepository["updateStatus"]>[3]) =>
        db.transaction(async (tx) => {
          const row = await repository.updateStatus(tx, file.id, ["pending"], patch);
          await tx.execute(sql`select pg_sleep(0.1)`);
          return row;
        });

      const results = await Promise.all([
        transition({ status: "processing", completedAt: new Date() }),
        transition({ status: "expired", stagingKey: null }),
      ]);

      const winners = results.filter((row) => row !== null);
      expect(winners).toHaveLength(1);
      expect(await repository.findById(file.id)).toMatchObject({ status: winners[0]!.status });
    });
  });

  describe("check constraints", () => {
    it("rejects a ready row with no storage_key", async () => {
      const file = await insertFile(db, ownerA.id, { status: "processing" });
      const { storageKey: _storageKey, ...withoutStorageKey } = readyFields(ownerA.id, file.id);

      await expectConstraintViolation(
        repository.updateStatus(db, file.id, ["processing"], withoutStorageKey),
        "files_ready_fields_check",
      );
    });

    it("accepts a ready row with every final field", async () => {
      const file = await insertFile(db, ownerA.id, { status: "processing" });
      const row = await repository.updateStatus(
        db,
        file.id,
        ["processing"],
        readyFields(ownerA.id, file.id),
      );
      expect(row).toMatchObject({ status: "ready", stagingKey: null });
    });

    it("rejects an attachment type without an id", async () => {
      await expectConstraintViolation(
        insertFile(db, ownerA.id, { attachedToType: "expense" }),
        "files_attachment_check",
      );
    });

    it("rejects an original name longer than 255 characters", async () => {
      await expectConstraintViolation(
        insertFile(db, ownerA.id, { originalName: "a".repeat(256) }),
        "files_original_name_length_check",
      );
    });

    it("refuses two rows with the same storage_key", async () => {
      const first = await insertFile(db, ownerA.id, { status: "processing" });
      const second = await insertFile(db, ownerA.id, { status: "processing" });
      const ready = readyFields(ownerA.id, first.id);
      await repository.updateStatus(db, first.id, ["processing"], ready);

      const err = await repository
        .updateStatus(db, second.id, ["processing"], ready)
        .catch((error: unknown) => error);
      expect(getPgError(err)).toMatchObject({
        code: PgErrorCode.UniqueViolation,
        constraint: "files_storage_key_key",
      });
    });
  });

  describe("quota and pending count", () => {
    it("counts declared bytes until ready, stored bytes once ready, and ignores finished files", async () => {
      await insertFile(db, ownerA.id, { declaredSizeBytes: 1_000 });
      await insertFile(db, ownerA.id, { status: "processing", declaredSizeBytes: 2_000 });
      const ready = await insertFile(db, ownerA.id, {
        status: "processing",
        declaredSizeBytes: 4_000,
      });
      await repository.updateStatus(db, ready.id, ["processing"], {
        ...readyFields(ownerA.id, ready.id),
        sizeBytes: 300,
      });
      await insertFile(db, ownerA.id, { status: "rejected", declaredSizeBytes: 8_000 });
      await insertFile(db, ownerA.id, { status: "expired", declaredSizeBytes: 16_000 });

      expect(await repository.sumQuotaBytesForOwner(ownerA.id)).toBe(1_000 + 2_000 + 300);
      expect(await repository.countPendingForOwner(ownerA.id)).toBe(1);
    });

    it("is zero for an owner with no files", async () => {
      expect(await repository.sumQuotaBytesForOwner(ownerB.id)).toBe(0);
      expect(await repository.countPendingForOwner(ownerB.id)).toBe(0);
    });
  });

  describe("maintenance finders", () => {
    it("finds processing rows not updated since the cut-off, in id order", async () => {
      const older = await insertFile(db, ownerA.id, {
        status: "processing",
        updatedAt: minutesAgo(90),
      });
      const old = await insertFile(db, ownerA.id, {
        status: "processing",
        updatedAt: minutesAgo(45),
      });
      await insertFile(db, ownerA.id, { status: "processing", updatedAt: minutesAgo(5) });
      await insertFile(db, ownerA.id, { status: "pending", updatedAt: minutesAgo(90) });

      const rows = await repository.findStuckProcessing(minutesAgo(30), 10);
      expect(rows.map((row) => row.id)).toEqual([older.id, old.id].sort());
      expect(await repository.findStuckProcessing(minutesAgo(30), 1)).toHaveLength(1);
    });

    it("pages stuck processing rows after the last id seen", async () => {
      const ids = await Promise.all(
        [0, 1, 2].map(async () => {
          const file = await insertFile(db, ownerA.id, {
            status: "processing",
            updatedAt: minutesAgo(45),
          });
          return file.id;
        }),
      );
      const [first, second, third] = ids.sort();

      const page = await repository.findStuckProcessing(minutesAgo(30), 2);
      expect(page.map((row) => row.id)).toEqual([first, second]);
      const next = await repository.findStuckProcessing(minutesAgo(30), 2, second);
      expect(next.map((row) => row.id)).toEqual([third]);
    });

    it("finds pending rows whose upload window closed before the cut-off", async () => {
      const expired = await insertFile(db, ownerA.id, { uploadExpiresAt: minutesAgo(120) });
      await insertFile(db, ownerA.id, { uploadExpiresAt: minutesAgo(10) });
      await insertFile(db, ownerA.id, { status: "processing", uploadExpiresAt: minutesAgo(120) });

      const rows = await repository.findExpiredPending(minutesAgo(60), 10);
      expect(rows.map((row) => row.id)).toEqual([expired.id]);
    });

    it("finds unattached files ready before the cut-off, uploads and system files alike", async () => {
      const readyAt = minutesAgo(25 * 60);
      const make = async (overrides: Parameters<typeof insertFile>[2]) => {
        const file = await insertFile(db, ownerA.id, { status: "processing", ...overrides });
        await repository.updateStatus(db, file.id, ["processing"], {
          ...readyFields(ownerA.id, file.id),
          readyAt,
        });
        return file;
      };

      const orphan = await make({});
      await make({ attachedToType: "expense", attachedToId: ownerA.id, attachedAt: new Date() });
      const systemOrphan = await make({ source: "system", purpose: "invoice_pdf" });

      const rows = await repository.findOrphans(minutesAgo(24 * 60), 10);
      expect(rows.map((row) => row.id).sort()).toEqual([orphan.id, systemOrphan.id].sort());
      expect(await repository.findOrphans(minutesAgo(26 * 60), 10)).toEqual([]);
    });

    it("finds deleted rows past the cut-off that haven't been purged", async () => {
      const eightDaysAgo = minutesAgo(8 * 24 * 60);
      const purgeable = await insertFile(db, ownerA.id, {
        status: "deleted",
        deletedAt: eightDaysAgo,
      });
      await insertFile(db, ownerA.id, {
        status: "deleted",
        deletedAt: eightDaysAgo,
        purgedAt: new Date(),
      });
      await insertFile(db, ownerA.id, { status: "deleted", deletedAt: minutesAgo(60) });

      const rows = await repository.findPurgeable(minutesAgo(7 * 24 * 60), 10);
      expect(rows.map((row) => row.id)).toEqual([purgeable.id]);
    });
  });
});

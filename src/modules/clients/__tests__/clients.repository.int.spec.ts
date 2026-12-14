import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getPgError, PgErrorCode } from "@/core/database/errors/pg-errors.js";
import { users, type UserRow } from "@/modules/users/users.tables.js";
import {
  buildClient,
  insertArchivedClient,
  insertClient,
} from "../../../../test/factories/clients.js";
import { insertUser } from "../../../../test/factories/users.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { ClientsRepository } from "../clients.repository.js";
import { clients } from "../clients.tables.js";
import { allowedFrom, targetOf } from "../domain/client-status.js";

const UNKNOWN_ID = "0193b3f4-0000-7000-8000-000000000000";
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

const expectConstraintViolation = async (promise: Promise<unknown>, constraint: string) => {
  const err = await promise.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(err, `expected ${constraint} to reject the write`).toBeDefined();
  expect(getPgError(err)).toMatchObject({ code: PgErrorCode.CheckViolation, constraint });
};

describe("ClientsRepository", () => {
  let db: TestDatabase;
  let repository: ClientsRepository;
  let ownerA: UserRow;
  let ownerB: UserRow;

  beforeAll(() => {
    db = connectTestDatabase();
    repository = new ClientsRepository(db);
  });

  afterAll(async () => {
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    ownerA = await insertUser(db);
    ownerB = await insertUser(db);
  });

  describe("insert", () => {
    it("inserts an active client under a Postgres-generated UUIDv7", async () => {
      const row = await repository.insert(db, buildClient(ownerA.id));

      expect(row.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect(row).toMatchObject({
        ownerId: ownerA.id,
        status: "active",
        companyName: "Acme Ltd",
        email: expect.stringMatching(/@acme\.example$/),
        country: "NG",
        archivedAt: null,
      });
      expect(row.createdAt).toBeInstanceOf(Date);
    });

    it("needs only a company name, or only a first name", async () => {
      const company = await repository.insert(db, {
        ownerId: ownerA.id,
        companyName: "Solo",
        email: "solo@example.test",
      });
      expect(company).toMatchObject({
        companyName: "Solo",
        firstName: null,
        lastName: null,
        displayName: "Solo",
        email: "solo@example.test",
        notes: null,
      });

      const person = await repository.insert(db, {
        ownerId: ownerA.id,
        firstName: "Ada",
        email: "ada@example.test",
      });
      expect(person).toMatchObject({ companyName: null, firstName: "Ada", displayName: "Ada" });
    });

    it("refuses a client without a company name or a first name", async () => {
      await expectConstraintViolation(
        repository.insert(db, { ownerId: ownerA.id, lastName: "Obi", email: "obi@example.test" }),
        "clients_name_required_check",
      );
    });

    it("refuses a second unarchived client with the same email for one owner, any case", async () => {
      await repository.insert(db, buildClient(ownerA.id, { email: "billing@acme.example" }));

      const err = await repository
        .insert(db, buildClient(ownerA.id, { email: "BILLING@acme.example" }))
        .catch((error: unknown) => error);
      expect(getPgError(err)).toMatchObject({
        code: PgErrorCode.UniqueViolation,
        constraint: "clients_owner_email_key",
      });
    });

    it("lets another owner, or an archived client's email, be reused", async () => {
      await insertArchivedClient(db, ownerA.id, { email: "billing@acme.example" });
      await repository.insert(db, buildClient(ownerA.id, { email: "billing@acme.example" }));
      await repository.insert(db, buildClient(ownerB.id, { email: "billing@acme.example" }));
    });

    it("refuses an owner that doesn't exist", async () => {
      const err = await repository
        .insert(db, buildClient(UNKNOWN_ID))
        .catch((error: unknown) => error);
      expect(getPgError(err)?.code).toBe(PgErrorCode.ForeignKeyViolation);
    });
  });

  describe("ownership isolation", () => {
    it("findByIdForOwner returns null for owner B and unknown ids", async () => {
      const client = await insertClient(db, ownerA.id);

      expect(await repository.findByIdForOwner(ownerB.id, client.id)).toBeNull();
      expect(await repository.findByIdForOwner(ownerA.id, UNKNOWN_ID)).toBeNull();
      expect(await repository.findByIdForOwner(ownerA.id, client.id)).toEqual(client);
    });

    it("updateForOwner returns null for owner B and leaves A's row unchanged", async () => {
      const client = await insertClient(db, ownerA.id);

      expect(
        await repository.updateForOwner(db, ownerB.id, client.id, { companyName: "Hijack" }),
      ).toBeNull();
      expect(await repository.findByIdForOwner(ownerA.id, client.id)).toEqual(client);
    });

    it("updateStatusForOwner returns null for owner B and leaves A's row unchanged", async () => {
      const client = await insertClient(db, ownerA.id);

      const row = await repository.updateStatusForOwner(
        db,
        ownerB.id,
        client.id,
        allowedFrom("archive"),
        { status: targetOf("archive"), archivedAt: new Date() },
      );

      expect(row).toBeNull();
      expect(await repository.findByIdForOwner(ownerA.id, client.id)).toEqual(client);
    });
  });

  describe("updateForOwner", () => {
    it("updates the given columns, clears nulls and bumps updated_at", async () => {
      const client = await insertClient(db, ownerA.id, { updatedAt: minutesAgo(5) });

      const row = await repository.updateForOwner(db, ownerA.id, client.id, {
        companyName: "Acme Holdings",
        phone: null,
      });

      expect(row).toMatchObject({
        id: client.id,
        companyName: "Acme Holdings",
        displayName: "Acme Holdings",
        phone: null,
        email: client.email,
      });
      expect(row!.updatedAt.getTime()).toBeGreaterThan(client.updatedAt.getTime());
    });

    it("works on an archived client and keeps it archived", async () => {
      const client = await insertArchivedClient(db, ownerA.id);

      const row = await repository.updateForOwner(db, ownerA.id, client.id, { city: "Abuja" });

      expect(row).toMatchObject({
        city: "Abuja",
        status: "archived",
        archivedAt: client.archivedAt,
      });
    });

    it("returns null for an unknown id", async () => {
      expect(
        await repository.updateForOwner(db, ownerA.id, UNKNOWN_ID, { companyName: "X" }),
      ).toBeNull();
    });
  });

  describe("updateStatusForOwner", () => {
    it("archives an active client and restores it", async () => {
      const client = await insertClient(db, ownerA.id);
      const archivedAt = new Date();

      const archived = await repository.updateStatusForOwner(
        db,
        ownerA.id,
        client.id,
        allowedFrom("archive"),
        { status: targetOf("archive"), archivedAt },
      );
      expect(archived).toMatchObject({ status: "archived", archivedAt });

      const restored = await repository.updateStatusForOwner(
        db,
        ownerA.id,
        client.id,
        allowedFrom("restore"),
        { status: targetOf("restore"), archivedAt: null },
      );
      expect(restored).toMatchObject({ status: "active", archivedAt: null });
    });

    it("returns null for a client whose status isn't in from", async () => {
      const client = await insertArchivedClient(db, ownerA.id);

      const row = await repository.updateStatusForOwner(
        db,
        ownerA.id,
        client.id,
        allowedFrom("archive"),
        { status: "archived", archivedAt: new Date() },
      );

      expect(row).toBeNull();
      expect(await repository.findByIdForOwner(ownerA.id, client.id)).toEqual(client);
    });

    it("returns null for an unknown id", async () => {
      const row = await repository.updateStatusForOwner(
        db,
        ownerA.id,
        UNKNOWN_ID,
        allowedFrom("archive"),
        { status: "archived", archivedAt: new Date() },
      );
      expect(row).toBeNull();
    });

    it("lets exactly one of two concurrent archives win", async () => {
      const client = await insertClient(db, ownerA.id);

      // Each update runs in its own transaction on its own connection and holds its row lock
      // for a moment, so the second one waits and then re-checks the status.
      const archive = () =>
        db.transaction(async (tx) => {
          const row = await repository.updateStatusForOwner(
            tx,
            ownerA.id,
            client.id,
            allowedFrom("archive"),
            { status: targetOf("archive"), archivedAt: new Date() },
          );
          await tx.execute(sql`select pg_sleep(0.1)`);
          return row;
        });

      const results = await Promise.all([archive(), archive()]);

      expect(results.filter((row) => row !== null)).toHaveLength(1);
      expect(await repository.findByIdForOwner(ownerA.id, client.id)).toMatchObject({
        status: "archived",
      });
    });
  });

  describe("check constraints", () => {
    it("rejects archived without archived_at", async () => {
      await expectConstraintViolation(
        insertClient(db, ownerA.id, { status: "archived", archivedAt: null }),
        "clients_archived_check",
      );
    });

    it("rejects active with archived_at", async () => {
      await expectConstraintViolation(
        insertClient(db, ownerA.id, { status: "active", archivedAt: new Date() }),
        "clients_archived_check",
      );
    });

    it("rejects a status change that leaves archived_at behind", async () => {
      const client = await insertArchivedClient(db, ownerA.id);
      await expectConstraintViolation(
        repository.updateStatusForOwner(db, ownerA.id, client.id, ["archived"], {
          status: "active",
          archivedAt: client.archivedAt,
        }),
        "clients_archived_check",
      );
    });

    it("rejects a lowercase country", async () => {
      await expectConstraintViolation(
        insertClient(db, ownerA.id, { country: "ng" }),
        "clients_country_check",
      );
    });

    it.each([
      ["an empty company name", { companyName: "" }, "company_name"],
      ["a 201-character company name", { companyName: "a".repeat(201) }, "company_name"],
      ["an empty first name", { firstName: "" }, "first_name"],
      ["a 101-character first name", { firstName: "a".repeat(101) }, "first_name"],
    ])("rejects %s", async (_label, overrides, column) => {
      await expectConstraintViolation(
        insertClient(db, ownerA.id, overrides),
        `clients_${column}_length_check`,
      );
    });

    it("accepts the longest names", async () => {
      const row = await insertClient(db, ownerA.id, {
        companyName: "a".repeat(200),
        firstName: "b".repeat(100),
        lastName: "c".repeat(100),
      });
      expect(row.displayName).toHaveLength(200);
    });

    it("sets display_name itself: the full name without a company", async () => {
      const row = await insertClient(db, ownerA.id, { companyName: null });
      expect(row.displayName).toBe("Ada Obi");

      const updated = await repository.updateForOwner(db, ownerA.id, row.id, {
        lastName: null,
      });
      expect(updated?.displayName).toBe("Ada");
    });

    it.each([
      ["last_name", { lastName: "a".repeat(101) }],
      ["email", { email: `${"a".repeat(250)}@x.io` }],
      ["phone", { phone: "1".repeat(41) }],
      ["postal_code", { postalCode: "1".repeat(21) }],
      ["tax_id", { taxId: "1".repeat(51) }],
      ["notes", { notes: "a".repeat(5001) }],
    ])("rejects an overlong %s", async (column, overrides) => {
      await expectConstraintViolation(
        insertClient(db, ownerA.id, overrides),
        `clients_${column}_length_check`,
      );
    });
  });

  describe("owner deletion", () => {
    it("deletes the owner's clients and nobody else's", async () => {
      await insertClient(db, ownerA.id);
      await insertArchivedClient(db, ownerA.id);
      const other = await insertClient(db, ownerB.id);

      await db.delete(users).where(eq(users.id, ownerA.id));

      expect(await db.$count(clients, eq(clients.ownerId, ownerA.id))).toBe(0);
      expect(await repository.findByIdForOwner(ownerB.id, other.id)).toEqual(other);
    });
  });
});

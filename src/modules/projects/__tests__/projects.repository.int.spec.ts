import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getPgError, PgErrorCode } from "@/core/database/errors/pg-errors.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertSignedContract } from "../../../../test/factories/contracts.js";
import {
  buildMilestones,
  buildProject,
  insertArchivedProject,
  insertCompletedProject,
  insertProject,
} from "../../../../test/factories/projects.js";
import { insertUser } from "../../../../test/factories/users.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { allowedFrom } from "../domain/project-status.js";
import { ProjectsRepository } from "../projects.repository.js";
import { type NewMilestoneRow, milestones, projects } from "../projects.tables.js";

const UNKNOWN_ID = "0193b3f4-0000-7000-8000-000000000000";

const expectViolation = async (promise: Promise<unknown>, code: string, constraint: string) => {
  const err = await promise.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(err, `expected ${constraint} to reject the write`).toBeDefined();
  expect(getPgError(err)).toMatchObject({ code, constraint });
};

const expectCheck = (promise: Promise<unknown>, constraint: string) =>
  expectViolation(promise, PgErrorCode.CheckViolation, constraint);

const expectUnique = (promise: Promise<unknown>, constraint: string) =>
  expectViolation(promise, PgErrorCode.UniqueViolation, constraint);

const expectForeignKey = (promise: Promise<unknown>, constraint: string) =>
  expectViolation(promise, PgErrorCode.ForeignKeyViolation, constraint);

describe("ProjectsRepository", () => {
  let db: TestDatabase;
  let repository: ProjectsRepository;
  let ownerA: UserRow;
  let ownerB: UserRow;
  let clientA: ClientRow;
  let clientB: ClientRow;

  beforeAll(() => {
    db = connectTestDatabase();
    repository = new ProjectsRepository(db);
  });

  afterAll(async () => {
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    ownerA = await insertUser(db);
    ownerB = await insertUser(db);
    clientA = await insertClient(db, ownerA.id);
    clientB = await insertClient(db, ownerB.id);
  });

  describe("insert", () => {
    it("inserts an active project under a UUIDv7 with the table defaults", async () => {
      const row = await repository.insert(db, {
        ownerId: ownerA.id,
        clientId: clientA.id,
        title: "Brand refresh",
        currency: "USD",
        billingType: "fixed",
        totalAmount: 900_000_000_000_000,
      });

      expect(row.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect(row).toMatchObject({
        status: "active",
        contractId: null,
        description: null,
        totalAmount: 900_000_000_000_000,
        taxRateBps: 0,
        completedAt: null,
        archivedAt: null,
      });
    });

    it("refuses an unknown owner, client or contract", async () => {
      await expectForeignKey(
        repository.insert(db, buildProject(UNKNOWN_ID, clientA.id)),
        "projects_owner_id_users_id_fkey",
      );
      await expectForeignKey(
        repository.insert(db, buildProject(ownerA.id, UNKNOWN_ID)),
        "projects_client_id_clients_id_fkey",
      );
      await expectForeignKey(
        repository.insert(db, buildProject(ownerA.id, clientA.id, { contractId: UNKNOWN_ID })),
        "projects_contract_id_contracts_id_fkey",
      );
    });
  });

  describe("insertMilestones", () => {
    it("inserts pending milestones with the table defaults", async () => {
      const project = await repository.insert(db, buildProject(ownerA.id, clientA.id));
      const rows = await repository.insertMilestones(db, [
        { ownerId: ownerA.id, projectId: project.id, position: 0, title: "All", amount: 190000 },
      ]);

      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        status: "pending",
        description: null,
        dueOn: null,
        invoiceTrigger: "on_completion",
        completedAt: null,
      });
    });

    it("accepts an empty list", async () => {
      expect(await repository.insertMilestones(db, [])).toEqual([]);
    });

    it("stores nothing when one row is refused", async () => {
      const project = await repository.insert(db, buildProject(ownerA.id, clientA.id));
      const [first, second] = buildMilestones().map((item) => ({
        ...item,
        ownerId: ownerA.id,
        projectId: project.id,
      }));

      await expectCheck(
        repository.insertMilestones(db, [first!, { ...second!, amount: 0 }]),
        "milestones_amount_check",
      );
      expect(await db.$count(milestones)).toBe(0);
    });
  });

  describe("unique indexes", () => {
    it("a contract becomes at most one project, across owners, and many have none", async () => {
      const { contract } = await insertSignedContract(db, ownerA.id, clientA.id);
      await insertProject(db, ownerA.id, clientA.id, { contractId: contract.id });
      await insertProject(db, ownerA.id, clientA.id);
      await insertProject(db, ownerA.id, clientA.id);

      await expectUnique(
        insertProject(db, ownerA.id, clientA.id, { contractId: contract.id }),
        "projects_contract_id_key",
      );
      await expectUnique(
        insertProject(db, ownerB.id, clientB.id, { contractId: contract.id }),
        "projects_contract_id_key",
      );
      expect(await db.$count(projects)).toBe(3);
    });

    it("a position is used once per project", async () => {
      const { project } = await insertProject(db, ownerA.id, clientA.id);
      await insertProject(db, ownerA.id, clientA.id);

      await expectUnique(
        repository.insertMilestones(db, [
          { ownerId: ownerA.id, projectId: project.id, position: 1, title: "Again", amount: 1 },
        ]),
        "milestones_project_position_key",
      );
    });
  });

  describe("projects checks", () => {
    const insertWith = async (overrides: Parameters<typeof insertProject>[3]) =>
      (await insertProject(db, ownerA.id, clientA.id, overrides)).project;

    it.each([
      ["projects_title_length_check", { title: "" }],
      ["projects_title_length_check", { title: "a".repeat(201) }],
      ["projects_description_length_check", { description: "a".repeat(5001) }],
      ["projects_currency_check", { currency: "usd" }],
      ["projects_total_amount_check", { totalAmount: 0 }],
      ["projects_total_amount_check", { totalAmount: -1 }],
      ["projects_tax_rate_bps_check", { taxRateBps: -1 }],
      ["projects_tax_rate_bps_check", { taxRateBps: 10001 }],
      ["projects_completed_check", { completedAt: new Date() }],
      ["projects_completed_check", { status: "completed" as const }],
      ["projects_archived_check", { archivedAt: new Date() }],
      ["projects_archived_check", { status: "archived" as const }],
      [
        "projects_archived_check",
        { status: "completed" as const, completedAt: new Date(), archivedAt: new Date() },
      ],
    ])("%s rejects a bad row (case %#)", async (constraint, overrides) => {
      await expectCheck(insertWith(overrides), constraint);
    });

    it("accepts every bounded value at its limit", async () => {
      const row = await insertWith({
        title: "a".repeat(200),
        description: "a".repeat(5000),
        taxRateBps: 10000,
      });
      expect(row.description).toHaveLength(5000);
    });

    it("stores completed projects, and archived ones with and without completed_at", async () => {
      const completedAt = new Date("2027-01-04T10:00:00Z");
      const completed = await insertCompletedProject(db, ownerA.id, clientA.id, { completedAt });
      const archived = await insertArchivedProject(db, ownerA.id, clientA.id);
      const archivedCompleted = await insertArchivedProject(db, ownerA.id, clientA.id, {
        completedAt,
      });

      expect(completed.project).toMatchObject({ status: "completed", completedAt });
      expect(completed.milestones.map((m) => m.status)).toEqual(["completed", "completed"]);
      expect(archived.project).toMatchObject({ status: "archived", completedAt: null });
      expect(archivedCompleted.project).toMatchObject({ status: "archived", completedAt });
    });
  });

  describe("milestones checks", () => {
    const insertWith = async (overrides: Partial<NewMilestoneRow>) => {
      const { milestones: rows } = await insertProject(db, ownerA.id, clientA.id, {
        totalAmount: 1000,
        milestones: [{ position: 0, title: "Delivery", amount: 1000, ...overrides }],
      });
      return rows[0];
    };

    it.each([
      ["milestones_position_check", { position: -1 }],
      ["milestones_position_check", { position: 100 }],
      ["milestones_title_length_check", { title: "" }],
      ["milestones_title_length_check", { title: "a".repeat(201) }],
      ["milestones_description_length_check", { description: "a".repeat(1001) }],
      ["milestones_amount_check", { amount: 0 }],
      ["milestones_due_on_check", { invoiceTrigger: "on_due_date" as const }],
      ["milestones_completed_check", { completedAt: new Date() }],
      ["milestones_completed_check", { status: "completed" as const }],
    ])("%s rejects a bad row (case %#)", async (constraint, overrides) => {
      await expectCheck(insertWith(overrides), constraint);
    });

    it.each([0, 99])("accepts position %s", async (position) => {
      expect((await insertWith({ position }))?.position).toBe(position);
    });

    it("accepts every bounded text at its limit", async () => {
      const row = await insertWith({ title: "a".repeat(200), description: "a".repeat(1000) });
      expect(row?.description).toHaveLength(1000);
    });
  });

  describe("deletes", () => {
    it("removes the milestones with their project", async () => {
      const { project } = await insertProject(db, ownerA.id, clientA.id);
      await db.delete(projects).where(eq(projects.id, project.id));
      expect(await db.$count(milestones)).toBe(0);
    });
  });

  describe("owner-scoped reads", () => {
    it("findByIdForOwner returns only the owner's project", async () => {
      const { project } = await insertProject(db, ownerA.id, clientA.id);

      expect(await repository.findByIdForOwner(ownerA.id, project.id)).toEqual(project);
      expect(await repository.findByIdForOwner(ownerB.id, project.id)).toBeNull();
      expect(await repository.findByIdForOwner(ownerA.id, UNKNOWN_ID)).toBeNull();
    });

    it("findMilestonesForOwner returns one project's milestones by position", async () => {
      const [first, second] = buildMilestones();
      const { project } = await insertProject(db, ownerA.id, clientA.id, {
        milestones: [second!, first!],
      });
      await insertProject(db, ownerA.id, clientA.id);

      const rows = await repository.findMilestonesForOwner(ownerA.id, project.id);
      expect(rows.map((m) => [m.projectId, m.position, m.title])).toEqual([
        [project.id, 0, "Deposit"],
        [project.id, 1, "Delivery"],
      ]);
      expect(await repository.findMilestonesForOwner(ownerB.id, project.id)).toEqual([]);
    });

    it("lockForOwner locks only the owner's project", async () => {
      const { project } = await insertProject(db, ownerA.id, clientA.id);

      await db.transaction(async (tx) => {
        expect(await repository.lockForOwner(tx, ownerB.id, project.id)).toBeNull();
        await db.transaction(async (other) => {
          await other.select().from(projects).for("update", { noWait: true });
        });

        expect(await repository.lockForOwner(tx, ownerA.id, project.id)).toEqual(project);
        const err = await db
          .transaction((other) => other.select().from(projects).for("update", { noWait: true }))
          .catch((error: unknown) => error);
        expect(getPgError(err)?.code).toBe("55P03");
      });
    });
  });

  describe("owner-scoped writes", () => {
    it("updateActiveForOwner updates only the owner's active project", async () => {
      const { project } = await insertProject(db, ownerA.id, clientA.id);
      const { project: done } = await insertCompletedProject(db, ownerA.id, clientA.id);
      const patch = { title: "Renamed" };

      expect(await repository.updateActiveForOwner(db, ownerB.id, project.id, patch)).toBeNull();
      expect(await repository.updateActiveForOwner(db, ownerA.id, done.id, patch)).toBeNull();
      expect(await repository.updateActiveForOwner(db, ownerA.id, project.id, patch)).toMatchObject(
        { id: project.id, title: "Renamed" },
      );
    });

    it("milestone writes ignore other owners and other projects", async () => {
      const { project, milestones: rows } = await insertProject(db, ownerA.id, clientA.id);
      const { project: other } = await insertProject(db, ownerA.id, clientA.id);
      const id = rows[0]!.id;
      const item = { ...buildMilestones()[0]!, title: "Hijacked", description: null, dueOn: null };
      const update = { ...item, invoiceTrigger: "on_completion" as const };

      await repository.shiftMilestonesForOwner(db, ownerB.id, project.id);
      for (const [ownerId, projectId] of [
        [ownerB.id, project.id],
        [ownerA.id, other.id],
      ] as const) {
        await repository.updateMilestoneForOwner(db, ownerId, projectId, id, update);
        await repository.deleteMilestonesForOwner(db, ownerId, projectId, [id]);
      }

      expect(await repository.findMilestonesForOwner(ownerA.id, project.id)).toEqual(rows);
    });

    it("shiftMilestonesForOwner moves one project's milestones up by 50", async () => {
      const { project } = await insertProject(db, ownerA.id, clientA.id);
      const { project: other } = await insertProject(db, ownerA.id, clientA.id);

      await repository.shiftMilestonesForOwner(db, ownerA.id, project.id);

      const positionsOf = async (id: string) =>
        (await repository.findMilestonesForOwner(ownerA.id, id)).map((m) => m.position);
      expect(await positionsOf(project.id)).toEqual([50, 51]);
      expect(await positionsOf(other.id)).toEqual([0, 1]);
    });

    it("deleteForOwner deletes only the owner's active manual project", async () => {
      const { project } = await insertProject(db, ownerA.id, clientA.id);
      const { project: done } = await insertCompletedProject(db, ownerA.id, clientA.id);
      const { contract } = await insertSignedContract(db, ownerA.id, clientA.id);
      const { project: fromContract } = await insertProject(db, ownerA.id, clientA.id, {
        contractId: contract.id,
      });

      expect(await repository.deleteForOwner(db, ownerB.id, project.id)).toBe(false);
      expect(await repository.deleteForOwner(db, ownerA.id, done.id)).toBe(false);
      expect(await repository.deleteForOwner(db, ownerA.id, fromContract.id)).toBe(false);
      expect(await db.$count(projects)).toBe(3);
      expect(await repository.deleteForOwner(db, ownerA.id, project.id)).toBe(true);
      expect(await repository.findByIdForOwner(ownerA.id, project.id)).toBeNull();
    });
  });

  describe("transitionForOwner", () => {
    it("applies the patch from an allowed status", async () => {
      const { project } = await insertProject(db, ownerA.id, clientA.id);
      const completedAt = new Date("2027-01-04T10:00:00Z");

      const row = await repository.transitionForOwner(
        db,
        ownerA.id,
        project.id,
        allowedFrom("complete"),
        { status: "completed", completedAt },
      );
      expect(row).toMatchObject({ id: project.id, status: "completed", completedAt });
    });

    it("returns null and changes nothing from another status or for another owner", async () => {
      const { project } = await insertProject(db, ownerA.id, clientA.id);
      const patch = { status: "archived", archivedAt: new Date() } as const;

      expect(
        await repository.transitionForOwner(db, ownerA.id, project.id, ["completed"], patch),
      ).toBeNull();
      expect(
        await repository.transitionForOwner(
          db,
          ownerB.id,
          project.id,
          allowedFrom("archive"),
          patch,
        ),
      ).toBeNull();
      expect(await repository.findByIdForOwner(ownerA.id, project.id)).toEqual(project);
    });
  });
});

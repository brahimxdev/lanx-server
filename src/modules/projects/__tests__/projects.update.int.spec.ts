import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { asc, eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityRecorder, activityEvents } from "@/core/activity/index.js";
import { MAX_MINOR_AMOUNT } from "@/core/money/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertArchivedClient, insertClient } from "../../../../test/factories/clients.js";
import { insertSignedContract } from "../../../../test/factories/contracts.js";
import { insertInvoice } from "../../../../test/factories/invoices.js";
import {
  insertArchivedProject,
  insertCompletedProject,
  insertProject,
} from "../../../../test/factories/projects.js";
import { insertUser } from "../../../../test/factories/users.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import { expectOwnerIsolation } from "../../../../test/helpers/ownership.js";
import { createProjectsTestApp } from "../../../../test/helpers/projects-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";
import { ProjectsRepository } from "../projects.repository.js";
import { ProjectsService } from "../projects.service.js";
import {
  type MilestoneRow,
  milestones,
  type NewMilestoneRow,
  projects,
} from "../projects.tables.js";

const COMPLETED_AT = new Date("2027-01-04T10:00:00.000Z");

type Item = Omit<NewMilestoneRow, "ownerId" | "projectId">;

const pending = (title: string, position: number, amount = 100): Item => ({
  title,
  position,
  amount,
  description: null,
  dueOn: null,
  invoiceTrigger: "on_completion",
});

const completed = (title: string, position: number, amount = 100): Item => ({
  ...pending(title, position, amount),
  dueOn: "2027-01-05",
  invoiceTrigger: "on_due_date",
  status: "completed",
  completedAt: COMPLETED_AT,
});

const inputOf = (
  { id, title, description, amount, dueOn, invoiceTrigger }: MilestoneRow,
  overrides: object = {},
) => ({ id, title, description, amount, dueOn, invoiceTrigger, ...overrides });

interface AmountItem {
  amount: number;
  [field: string]: unknown;
}

const scheduleOf = (items: AmountItem[], overrides: object = {}) => ({
  billingType: "milestone",
  totalAmount: items.reduce((total, { amount }) => total + amount, 0),
  milestones: items,
  ...overrides,
});

// TRD §9 rows 1, 2, 3, 12, 13, 15-20, 25, 29
describe("Update projects", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let ownerA: UserRow;
  let ownerB: UserRow;
  let clientA: ClientRow;
  let tokenA: string;
  let tokenB: string;

  beforeAll(async () => {
    db = connectTestDatabase();
    redis = connectTestRedis();
    ({ app } = await createProjectsTestApp(db));
  });

  afterAll(async () => {
    await app.close();
    await redis.quit();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    await flushTestRedis(redis);
    ownerA = await insertUser(db);
    ownerB = await insertUser(db);
    clientA = await insertClient(db, ownerA.id);
    tokenA = await issueAccessToken(app, ownerA.id);
    tokenB = await issueAccessToken(app, ownerB.id);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const http = () => request(app.getHttpServer());
  const patchProject = (id: string, body: object) =>
    http().patch(`/projects/${id}`).set(authHeader(tokenA)).send(body);

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  const snapshot = async () => ({
    projects: await db.select().from(projects).orderBy(asc(projects.id)),
    milestones: await db.select().from(milestones).orderBy(asc(milestones.id)),
    activity: await db.select().from(activityEvents),
  });

  const expectRefused = async (
    id: string,
    body: object,
    errorCode: string,
    statusCode: number,
  ): Promise<request.Response> => {
    const before = await snapshot();
    const res = await patchProject(id, body);
    expectProblem(res, errorCode, statusCode);
    expect(await snapshot()).toEqual(before);
    return res;
  };

  const storedSchedule = async (projectId: string) =>
    db
      .select()
      .from(milestones)
      .where(eq(milestones.projectId, projectId))
      .orderBy(asc(milestones.position));

  const insertWith = (items: Item[]) =>
    insertProject(db, ownerA.id, clientA.id, { milestones: items });

  const insertContractProject = async () => {
    const { contract } = await insertSignedContract(db, ownerA.id, clientA.id);
    return insertProject(db, ownerA.id, clientA.id, { contractId: contract.id });
  };

  describe("fields", () => {
    it("updates the given fields, leaves the rest and records project.updated", async () => {
      const { project, milestones: rows } = await insertWith([pending("A", 0)]);

      const res = await patchProject(project.id, { title: "Renamed", description: "" });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        id: project.id,
        title: "Renamed",
        description: null,
        currency: project.currency,
        taxRateBps: project.taxRateBps,
        clientId: clientA.id,
      });
      expect(await storedSchedule(project.id)).toEqual(rows);
      expect(await db.select().from(activityEvents)).toEqual([
        expect.objectContaining({
          ownerId: ownerA.id,
          subjectType: "project",
          subjectId: project.id,
          action: "project.updated",
          actor: "owner",
          data: {},
        }),
      ]);
    });

    it("changes the client, currency and tax rate while nothing is completed", async () => {
      const { project } = await insertWith([pending("A", 0)]);
      const other = await insertClient(db, ownerA.id);
      const body = { clientId: other.id, currency: "EUR", taxRateBps: 0 };

      const res = await patchProject(project.id, body);

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject(body);
    });

    it("refuses each changed term once a milestone is completed: 409 PROJECT_MILESTONE_LOCKED", async () => {
      const { project } = await insertWith([completed("A", 0), pending("B", 1)]);
      const other = await insertClient(db, ownerA.id);

      for (const body of [{ clientId: other.id }, { currency: "EUR" }, { taxRateBps: 0 }]) {
        await expectRefused(project.id, body, "PROJECT_MILESTONE_LOCKED", 409);
      }
    });

    it("accepts the current terms with a completed milestone and a client archived since", async () => {
      const archived = await insertArchivedClient(db, ownerA.id);
      const { project } = await insertProject(db, ownerA.id, archived.id, {
        milestones: [completed("A", 0)],
      });

      const res = await patchProject(project.id, {
        clientId: archived.id,
        currency: project.currency,
        taxRateBps: project.taxRateBps,
      });

      expect(res.status).toBe(200);
    });

    it("refuses an archived client, and hides another owner's", async () => {
      const { project } = await insertWith([pending("A", 0)]);
      const archived = await insertArchivedClient(db, ownerA.id);
      const foreign = await insertClient(db, ownerB.id);

      await expectRefused(project.id, { clientId: archived.id }, "CLIENT_ARCHIVED", 409);
      await expectRefused(project.id, { clientId: foreign.id }, "NOT_FOUND", 404);
    });
  });

  describe("schedule", () => {
    it("changes, adds, removes and reorders in one PATCH, keeping ids and completedAt", async () => {
      const {
        project,
        milestones: [done, dropped, edited],
      } = await insertWith([completed("Done", 0), pending("Dropped", 1), pending("Edited", 2)]);
      const items = [
        inputOf(edited!, { title: "Changed", amount: 250 }),
        { title: "Added", amount: 40 },
        inputOf(done!),
      ];

      const res = await patchProject(project.id, { schedule: scheduleOf(items) });

      expect(res.status).toBe(200);
      expect(res.body.schedule).toMatchObject({
        billingType: "milestone",
        totalAmount: 390,
        milestones: [
          { id: edited!.id, position: 0, title: "Changed", amount: 250, status: "pending" },
          { position: 1, title: "Added", amount: 40, status: "pending", completedAt: null },
          {
            id: done!.id,
            position: 2,
            title: "Done",
            status: "completed",
            completedAt: COMPLETED_AT.toISOString(),
          },
        ],
      });
      const stored = await storedSchedule(project.id);
      expect(stored.map(({ id }) => id)).toEqual(
        res.body.schedule.milestones.map(({ id }: { id: string }) => id),
      );
      expect(stored.map(({ id }) => id)).not.toContain(dropped!.id);
    });

    it("changes the billing type with the schedule", async () => {
      const { project, milestones: rows } = await insertWith([pending("A", 0), pending("B", 1)]);

      const res = await patchProject(project.id, {
        schedule: scheduleOf([inputOf(rows[0]!)], { billingType: "fixed" }),
      });

      expect(res.status).toBe(200);
      expect(res.body.schedule).toMatchObject({ billingType: "fixed", totalAmount: 100 });
      expect(await storedSchedule(project.id)).toHaveLength(1);
    });

    // §9 row 16
    it("reverses 50 milestones, ending at positions 0 to 49", async () => {
      const { project, milestones: rows } = await insertWith(
        Array.from({ length: 50 }, (_, i) => pending(`M${i}`, i, i + 1)),
      );
      const reversed = [...rows].sort((a, b) => b.position - a.position);

      const res = await patchProject(project.id, {
        schedule: scheduleOf(reversed.map((row) => inputOf(row))),
      });

      expect(res.status).toBe(200);
      expect((await storedSchedule(project.id)).map(({ id, position }) => [id, position])).toEqual(
        reversed.map(({ id }, i) => [id, i]),
      );
    });

    // §9 row 16
    it("inserts in the middle and swaps rows around one that stays put", async () => {
      const {
        project,
        milestones: [a, b, c],
      } = await insertWith([pending("A", 0), pending("B", 1), pending("C", 2)]);

      const res = await patchProject(project.id, {
        schedule: scheduleOf([inputOf(a!), inputOf(c!), { title: "New", amount: 1 }, inputOf(b!)]),
      });

      expect(res.status).toBe(200);
      expect(
        (await storedSchedule(project.id)).map(({ title, position }) => [title, position]),
      ).toEqual([
        ["A", 0],
        ["C", 1],
        ["New", 2],
        ["B", 3],
      ]);
    });

    // §9 row 18
    it.each<[string, (done: MilestoneRow) => object[]]>([
      ["a changed title", (done) => [inputOf(done, { title: "Other" })]],
      ["a changed description", (done) => [inputOf(done, { description: "Other" })]],
      ["a changed amount", (done) => [inputOf(done, { amount: 99 })]],
      ["a changed due date", (done) => [inputOf(done, { dueOn: "2027-02-01" })]],
      ["a changed trigger", (done) => [inputOf(done, { invoiceTrigger: "on_completion" })]],
      ["no id", (done) => [inputOf(done, { id: undefined })]],
      ["no entry at all", () => []],
    ])("refuses a completed milestone sent with %s: 409", async (_label, entriesFor) => {
      const { project, milestones: rows } = await insertWith([
        completed("Done", 0),
        pending("Next", 1),
      ]);
      const items = [inputOf(rows[1]!, { title: "Changed" }), ...entriesFor(rows[0]!)] as {
        amount: number;
      }[];

      await expectRefused(
        project.id,
        { schedule: scheduleOf(items) },
        "PROJECT_MILESTONE_LOCKED",
        409,
      );
    });

    // §9 row 17
    it("refuses unknown, foreign and repeated ids at their path, leaving the other row alone", async () => {
      const { project, milestones: own } = await insertWith([pending("A", 0)]);
      const { milestones: sibling } = await insertWith([pending("Sibling", 0)]);
      const clientB = await insertClient(db, ownerB.id);
      const { milestones: foreign } = await insertProject(db, ownerB.id, clientB.id);

      for (const id of [randomUUID(), sibling[0]!.id, foreign[0]!.id, own[0]!.id]) {
        const items = [inputOf(own[0]!), inputOf(own[0]!, { id, title: "Hijacked" })];
        const res = await expectRefused(
          project.id,
          { schedule: scheduleOf(items) },
          "VALIDATION_FAILED",
          422,
        );
        expect(res.body.errors).toEqual([
          expect.objectContaining({ path: "schedule.milestones.1.id" }),
        ]);
      }
    });

    // §9 row 3
    it("refuses a schedule that doesn't add up, with every problem", async () => {
      const { project, milestones: rows } = await insertWith([pending("A", 0), pending("B", 1)]);

      const mismatch = await expectRefused(
        project.id,
        {
          schedule: scheduleOf([inputOf(rows[1]!), inputOf(rows[0]!)], {
            billingType: "fixed",
            totalAmount: 1,
          }),
        },
        "PROJECT_SCHEDULE_INVALID",
        422,
      );
      expect(mismatch.body.problems).toEqual(["fixed_needs_one_milestone", "schedule_mismatch"]);

      const empty = await expectRefused(
        project.id,
        { schedule: scheduleOf([]) },
        "PROJECT_SCHEDULE_INVALID",
        422,
      );
      expect(empty.body.problems).toEqual(["zero_total", "no_milestones"]);
    });

    // §9 rows 2 and 29
    it.each([
      [
        "on_due_date without dueOn",
        "schedule.milestones.1.dueOn",
        [
          { title: "A", amount: 1 },
          { title: "B", amount: 1, invoiceTrigger: "on_due_date" },
        ],
        2,
      ],
      [
        "amounts past the largest",
        "schedule.milestones",
        [
          { title: "A", amount: MAX_MINOR_AMOUNT },
          { title: "B", amount: 1 },
        ],
        MAX_MINOR_AMOUNT,
      ],
    ])("refuses %s: 422 at %s", async (_label, path, items, totalAmount) => {
      const { project } = await insertWith([pending("A", 0)]);

      const res = await expectRefused(
        project.id,
        { schedule: scheduleOf(items, { totalAmount }) },
        "VALIDATION_FAILED",
        422,
      );
      expect(res.body.errors).toEqual([expect.objectContaining({ path })]);
    });
  });

  // §9 row 1
  it.each([
    ["an empty body", {}],
    ["an unknown field", { status: "completed" }],
    ["an empty title", { title: " " }],
    ["a bad currency", { currency: "XYZ" }],
    [
      "51 milestones",
      { schedule: scheduleOf(Array.from({ length: 51 }, () => ({ title: "x", amount: 1 }))) },
    ],
    ["a zero amount", { schedule: scheduleOf([{ title: "x", amount: 0 }]) }],
  ])("refuses %s: 422 VALIDATION_FAILED", async (_label, body) => {
    const { project } = await insertWith([pending("A", 0)]);

    await expectRefused(project.id, body, "VALIDATION_FAILED", 422);
  });

  // §9 row 19
  describe("a contract-based project", () => {
    it("accepts a title and description", async () => {
      const { project } = await insertContractProject();

      const res = await patchProject(project.id, { title: "Renamed", description: "Notes" });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ title: "Renamed", description: "Notes" });
    });

    it("refuses every contract term, even with its current value: 409 PROJECT_SCHEDULE_LOCKED", async () => {
      const { project, milestones: rows } = await insertContractProject();

      for (const body of [
        { clientId: project.clientId },
        { currency: project.currency },
        { taxRateBps: project.taxRateBps },
        { schedule: scheduleOf(rows.map((row) => inputOf(row))) },
      ]) {
        await expectRefused(
          project.id,
          { title: "Renamed", ...body },
          "PROJECT_SCHEDULE_LOCKED",
          409,
        );
      }
    });
  });

  // §9 row 20
  it("refuses a completed or archived project: 409 PROJECT_INVALID_STATE", async () => {
    for (const insert of [insertCompletedProject, insertArchivedProject]) {
      const { project } = await insert(db, ownerA.id, clientA.id);
      await expectRefused(project.id, { title: "Renamed" }, "PROJECT_INVALID_STATE", 409);
    }
  });

  it("rolls back every write when the activity write fails", async () => {
    const { project, milestones: rows } = await insertWith([pending("A", 0), pending("B", 1)]);
    const before = await snapshot();
    vi.spyOn(app.get(ActivityRecorder, { strict: false }), "record").mockRejectedValueOnce(
      new Error("activity write failed"),
    );

    const res = await patchProject(project.id, {
      title: "Renamed",
      schedule: scheduleOf([inputOf(rows[1]!), { title: "New", amount: 7 }]),
    });

    expect(res.status).toBe(500);
    expect(await snapshot()).toEqual(before);
  });

  // 07 TRD §9 row 15
  describe("a project with an invoiced milestone", () => {
    const insertInvoiced = async () => {
      const { project, milestones: rows } = await insertWith([pending("A", 0), pending("B", 1)]);
      const { invoice } = await insertInvoice(db, ownerA.id, clientA.id, { projectId: project.id });
      await db
        .update(milestones)
        .set({ invoiceId: invoice.id, autoInvoiceHandledAt: COMPLETED_AT })
        .where(eq(milestones.id, rows[0]!.id));
      const unlink = () =>
        app.get(ProjectsService, { strict: false }).unlinkInvoice(db, ownerA.id, invoice.id);
      return { project, billed: rows[0]!, other: rows[1]!, invoice, unlink };
    };

    it.each<[string, (billed: MilestoneRow, other: MilestoneRow) => AmountItem[]]>([
      ["changes", (billed, other) => [inputOf(billed, { title: "New" }), inputOf(other)] as never],
      ["removes", (_billed, other) => [inputOf(other)] as never],
    ])("refuses a schedule that %s it, until it is unlinked", async (_label, edit) => {
      const { project, billed, other, unlink } = await insertInvoiced();
      const body = { schedule: scheduleOf(edit(billed, other)) };

      await expectRefused(project.id, body, "PROJECT_MILESTONE_INVOICED", 409);
      await unlink();

      expect((await patchProject(project.id, body)).status).toBe(200);
    });

    it("refuses each changed term until it is unlinked", async () => {
      const { project, unlink } = await insertInvoiced();
      const client = await insertClient(db, ownerA.id);
      const terms = [{ clientId: client.id }, { currency: "EUR" }, { taxRateBps: 0 }];

      for (const body of terms) {
        await expectRefused(project.id, body, "PROJECT_MILESTONE_INVOICED", 409);
      }
      await unlink();

      for (const body of terms) expect((await patchProject(project.id, body)).status).toBe(200);
    });

    it("moves it, changes the others and keeps its link and marker", async () => {
      const { project, billed, other, invoice } = await insertInvoiced();

      const res = await patchProject(project.id, {
        title: "Renamed",
        schedule: scheduleOf([inputOf(other, { amount: 300 }), inputOf(billed)] as never),
      });

      expect(res.status).toBe(200);
      expect(await storedSchedule(project.id)).toEqual([
        expect.objectContaining({ id: other.id, amount: 300 }),
        expect.objectContaining({
          id: billed.id,
          position: 1,
          invoiceId: invoice.id,
          autoInvoiceHandledAt: COMPLETED_AT,
        }),
      ]);
    });
  });

  // 07 TRD §4.5
  it.each<[string, object, Date | null]>([
    ["keeps", { title: "Changed", description: "New", amount: 300 }, COMPLETED_AT],
    ["clears", { dueOn: "2027-02-01" }, null],
    ["clears", { dueOn: "2027-01-05", invoiceTrigger: "on_due_date" }, null],
  ])("%s the automatic invoice marker after %j", async (_label, change, expected) => {
    const { project, milestones: rows } = await insertWith([
      { ...pending("A", 0), autoInvoiceHandledAt: COMPLETED_AT },
    ]);

    const res = await patchProject(project.id, {
      schedule: scheduleOf([inputOf(rows[0]!, change)] as never),
    });

    expect(res.status).toBe(200);
    expect(await storedSchedule(project.id)).toEqual([
      expect.objectContaining({ ...change, autoInvoiceHandledAt: expected }),
    ]);
  });

  // §9 row 15
  it("applies the second of two concurrent edits to the first one's result", async () => {
    const { project, milestones: rows } = await insertWith([pending("A", 0), pending("B", 1)]);

    // Each edit removes the milestone the other one keeps, so whichever runs second must fail.
    const responses = await Promise.all(
      rows.map((row) =>
        patchProject(project.id, { schedule: scheduleOf([inputOf(row, { amount: 300 })]) }),
      ),
    );

    expect(responses.map(({ status }) => status).sort((a, b) => a - b)).toEqual([200, 422]);
    const winner = responses.findIndex(({ status }) => status === 200);
    expectProblem(responses[1 - winner]!, "VALIDATION_FAILED", 422);
    expect(await storedSchedule(project.id)).toEqual([
      expect.objectContaining({ id: rows[winner]!.id, position: 0, amount: 300 }),
    ]);
  });

  // §9 rows 12 and 13
  it.each<[string, (row: MilestoneRow) => object[]]>([
    ["changes", (row) => [inputOf(row, { title: "Changed" })]],
    ["removes", () => [{ title: "Replacement", amount: 100 }]],
  ])(
    "waits for a completion, then refuses an edit that %s that milestone",
    async (_label, edit) => {
      const { project, milestones: rows } = await insertWith([pending("A", 0)]);
      const repository = app.get(ProjectsRepository, { strict: false });
      const lock = vi.spyOn(repository, "lockForOwner");

      const patched = await db.transaction(async (tx) => {
        await tx.select().from(projects).where(eq(projects.id, project.id)).for("update");
        const response = patchProject(project.id, {
          schedule: scheduleOf(edit(rows[0]!) as AmountItem[]),
        }).then((res) => res);
        await vi.waitFor(() => expect(lock).toHaveBeenCalled());
        await tx
          .update(milestones)
          .set({ status: "completed", completedAt: COMPLETED_AT })
          .where(eq(milestones.id, rows[0]!.id));
        return { response };
      });

      expectProblem(await patched.response, "PROJECT_MILESTONE_LOCKED", 409);
      expect(await storedSchedule(project.id)).toEqual([
        expect.objectContaining({ id: rows[0]!.id, title: "A", status: "completed" }),
      ]);
    },
  );

  it("answers 404 for an unknown project and 422 for a malformed id", async () => {
    expectProblem(await patchProject(randomUUID(), { title: "x" }), "NOT_FOUND", 404);
    expectProblem(await patchProject("not-a-uuid", { title: "x" }), "VALIDATION_FAILED", 422);
  });

  // §9 row 25
  it("hides another owner's project and leaves it unchanged", async () => {
    const { project } = await insertWith([pending("A", 0)]);
    const before = await snapshot();

    await expectOwnerIsolation(app, tokenB, project.id, [
      { method: "patch", path: (id) => `/projects/${id}`, body: { title: "Hijacked" } },
      {
        method: "patch",
        path: (id) => `/projects/${id}`,
        body: { schedule: scheduleOf([{ title: "x", amount: 1 }]) },
      },
    ]);

    expect(await snapshot()).toEqual(before);
  });
});

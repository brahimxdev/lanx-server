import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { asc, eq, sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityRecorder, activityEvents } from "@/core/activity/index.js";
import type { DbExecutor } from "@/core/database/database.types.js";
import { DomainEvents } from "@/core/outbox/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertInvoice } from "../../../../test/factories/invoices.js";
import {
  buildMilestones,
  insertArchivedProject,
  insertCompletedProject,
  insertProject,
} from "../../../../test/factories/projects.js";
import { insertUser } from "../../../../test/factories/users.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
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
import { milestones, projects } from "../projects.tables.js";

const NOW = new Date("2027-01-04T10:00:00.000Z");
const COMPLETED_AT = new Date("2027-01-02T09:00:00.000Z");

const completedMilestones = () =>
  buildMilestones().map((item) => ({
    ...item,
    status: "completed" as const,
    completedAt: COMPLETED_AT,
  }));

// TRD §9 rows 10-13, 25
describe("Milestone actions", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let clock: FakeClock;
  let ownerA: UserRow;
  let ownerB: UserRow;
  let clientA: ClientRow;
  let tokenA: string;
  let tokenB: string;

  beforeAll(async () => {
    db = connectTestDatabase();
    redis = connectTestRedis();
    ({ app, clock } = await createProjectsTestApp(db));
  });

  afterAll(async () => {
    await app.close();
    await redis.quit();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    await flushTestRedis(redis);
    clock.set(NOW);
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
  const complete = (id: string, key: string | null = randomUUID()) => {
    const req = http().post(`/milestones/${id}/complete`).set(authHeader(tokenA));
    if (key !== null) req.set("Idempotency-Key", key);
    return req;
  };
  const reopen = (id: string) => http().post(`/milestones/${id}/reopen`).set(authHeader(tokenA));
  const getProject = async (id: string) => {
    const res = await http().get(`/projects/${id}`).set(authHeader(tokenA));
    expect(res.status).toBe(200);
    return res.body;
  };

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  const reload = async (id: string) => {
    const [row] = await db.select().from(milestones).where(eq(milestones.id, id));
    return row;
  };
  const activity = () => db.select().from(activityEvents).orderBy(asc(activityEvents.id));
  const snapshot = async () => ({
    projects: await db.select().from(projects).orderBy(asc(projects.id)),
    milestones: await db.select().from(milestones).orderBy(asc(milestones.id)),
    activity: await activity(),
  });

  const outboxMessages = async () => {
    const { rows } = await db.execute<{ topic: string; key: string; payload: unknown }>(
      sql`select topic, key, payload from nest_outbox.messages`,
    );
    return rows;
  };

  const insertActive = async () => {
    const { project, milestones: rows } = await insertProject(db, ownerA.id, clientA.id);
    return { project, first: rows[0]!, second: rows[1]! };
  };

  // Holds the project lock until every sent action is about to wait on it.
  const whileLocked = async (
    projectId: string,
    send: () => Promise<request.Response>[],
    change: (tx: DbExecutor) => Promise<unknown> = async () => undefined,
  ): Promise<request.Response[]> => {
    const lock = vi.spyOn(app.get(ProjectsRepository, { strict: false }), "lockForOwner");
    const { responses } = await db.transaction(async (tx) => {
      await tx.select().from(projects).where(eq(projects.id, projectId)).for("update");
      const pending = send();
      await vi.waitFor(() => expect(lock).toHaveBeenCalledTimes(pending.length));
      await change(tx);
      return { responses: Promise.all(pending) };
    });
    return responses;
  };

  it("completes in any order and reopens, recording both on the project", async () => {
    const { project, first, second } = await insertActive();

    const completed = await complete(second.id);

    expect(completed.status).toBe(200);
    expect(completed.body).toEqual({
      id: second.id,
      projectId: project.id,
      position: 1,
      title: second.title,
      description: second.description,
      amount: second.amount,
      dueOn: second.dueOn,
      invoiceTrigger: second.invoiceTrigger,
      status: "completed",
      completedAt: NOW.toISOString(),
      invoiceId: null,
    });
    expect(await reload(second.id)).toMatchObject({ status: "completed", completedAt: NOW });
    expect(await reload(first.id)).toEqual(first);

    const reopened = await reopen(second.id);

    expect(reopened.status).toBe(200);
    expect(reopened.body).toMatchObject({ id: second.id, status: "pending", completedAt: null });
    expect(await reload(second.id)).toMatchObject({ status: "pending", completedAt: null });

    const recorded = {
      ownerId: ownerA.id,
      subjectType: "project",
      subjectId: project.id,
      actor: "owner",
      data: { milestoneId: second.id, position: 1 },
    };
    expect(await activity()).toEqual([
      expect.objectContaining({ ...recorded, action: "milestone.completed" }),
      expect.objectContaining({ ...recorded, action: "milestone.reopened" }),
    ]);
  });

  it("moves the project's progress and never its status", async () => {
    const { project, first, second } = await insertActive();

    await complete(first.id).expect(200);
    expect(await getProject(project.id)).toMatchObject({
      status: "active",
      progress: { completedMilestones: 1, totalMilestones: 2, completedAmount: first.amount },
    });

    await complete(second.id).expect(200);
    expect(await getProject(project.id)).toMatchObject({
      status: "active",
      completedAt: null,
      progress: { completedMilestones: 2, completedAmount: first.amount + second.amount },
    });

    await reopen(first.id).expect(200);
    expect(await getProject(project.id)).toMatchObject({
      status: "active",
      progress: { completedMilestones: 1, completedAmount: second.amount },
    });
  });

  it("emits milestone.completed once, and nothing on a repeat or a reopen", async () => {
    const { project, first } = await insertActive();

    await complete(first.id).expect(200);
    const expected = [
      {
        topic: "milestone.completed",
        key: first.id,
        payload: { milestoneId: first.id, projectId: project.id, ownerId: ownerA.id },
      },
    ];
    expect(await outboxMessages()).toEqual(expected);

    await complete(first.id).expect(200);
    await reopen(first.id).expect(200);
    await reopen(first.id).expect(200);
    expect(await outboxMessages()).toEqual(expected);
  });

  it("rolls back the completion and its event together", async () => {
    const { first } = await insertActive();
    const before = await snapshot();
    const events = app.get(DomainEvents, { strict: false });
    const add = events.add.bind(events);
    vi.spyOn(events, "add").mockImplementationOnce(async (...args) => {
      await add(...args);
      throw new Error("Failure after the event was added");
    });

    expect((await complete(first.id)).status).toBe(500);

    expect(await snapshot()).toEqual(before);
    expect(await outboxMessages()).toEqual([]);
  });

  describe("repeats", () => {
    // §9 row 10
    it("replays a completion with the same key and leaves it unchanged with a new one", async () => {
      const { first } = await insertActive();
      const original = await complete(first.id, "milestone-1").expect(200);
      const before = await snapshot();
      clock.advance(60_000);

      const replayed = await complete(first.id, "milestone-1");
      const repeated = await complete(first.id, "milestone-2");

      expect(replayed.status).toBe(200);
      expect(replayed.headers["idempotent-replayed"]).toBe("true");
      expect(replayed.body).toEqual(original.body);
      expect(repeated.status).toBe(200);
      expect(repeated.headers["idempotent-replayed"]).toBeUndefined();
      expect(repeated.body).toEqual(original.body);
      expect(await snapshot()).toEqual(before);
      expect(before.activity).toHaveLength(1);
    });

    it("leaves a pending milestone unchanged on reopen", async () => {
      const { first } = await insertActive();
      const before = await snapshot();

      const res = await reopen(first.id);

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: "pending", completedAt: null });
      expect(await snapshot()).toEqual(before);
    });

    it.each([
      ["completed", insertCompletedProject],
      ["archived", insertArchivedProject],
    ])("answers 200 unchanged on a %s project", async (_status, insert) => {
      const { milestones: done } = await insert(db, ownerA.id, clientA.id, {
        completedAt: COMPLETED_AT,
      });
      const { milestones: pending } = await insert(db, ownerA.id, clientA.id);
      await db
        .update(milestones)
        .set({ status: "pending", completedAt: null })
        .where(eq(milestones.id, pending[0]!.id));
      const before = await snapshot();

      const completed = await complete(done[0]!.id);
      const reopened = await reopen(pending[0]!.id);

      expect(completed.status).toBe(200);
      expect(completed.body).toMatchObject({
        status: "completed",
        completedAt: COMPLETED_AT.toISOString(),
      });
      expect(reopened.status).toBe(200);
      expect(reopened.body).toMatchObject({ status: "pending", completedAt: null });
      expect(await snapshot()).toEqual(before);
    });
  });

  // §9 row 11
  it("refuses a completion without Idempotency-Key: 400 IDEMPOTENCY_KEY_REQUIRED", async () => {
    const { first } = await insertActive();
    const before = await snapshot();

    expectProblem(await complete(first.id, null), "IDEMPOTENCY_KEY_REQUIRED", 400);

    expect(await snapshot()).toEqual(before);
  });

  // §9 row 10
  it("counts two concurrent completions with different keys once", async () => {
    const { project, first } = await insertActive();

    const responses = await whileLocked(project.id, () =>
      [complete(first.id), complete(first.id)].map((req) => req.then((res) => res)),
    );

    expect(responses.map(({ status }) => status)).toEqual([200, 200]);
    expect(responses[0]!.body).toEqual(responses[1]!.body);
    expect(await activity()).toEqual([expect.objectContaining({ action: "milestone.completed" })]);
  });

  it.each(["completed", "archived"] as const)(
    "refuses to change a milestone of a %s project: 409 PROJECT_INVALID_STATE",
    async (status) => {
      const dates =
        status === "completed" ? { completedAt: COMPLETED_AT } : { archivedAt: COMPLETED_AT };
      const { milestones: pending } = await insertProject(db, ownerA.id, clientA.id, {
        status,
        ...dates,
      });
      const { milestones: done } = await insertProject(db, ownerA.id, clientA.id, {
        status,
        ...dates,
        milestones: completedMilestones(),
      });
      const before = await snapshot();

      for (const res of [await complete(pending[0]!.id), await reopen(done[0]!.id)]) {
        expectProblem(res, "PROJECT_INVALID_STATE", 409);
        expect(res.body.detail).toContain(`The project is ${status}.`);
      }

      expect(await snapshot()).toEqual(before);
    },
  );

  // 07 TRD §9 row 14
  describe("invoiced milestones", () => {
    const insertInvoiced = async (index: 0 | 1) => {
      const { project, milestones: rows } = await insertProject(db, ownerA.id, clientA.id, {
        milestones: completedMilestones(),
      });
      const { invoice } = await insertInvoice(db, ownerA.id, clientA.id, { projectId: project.id });
      const milestone = rows[index]!;
      await db
        .update(milestones)
        .set({ invoiceId: invoice.id, autoInvoiceHandledAt: COMPLETED_AT })
        .where(eq(milestones.id, milestone.id));
      return { project, milestone, invoice };
    };

    it.each([
      ["on_due_date", 0, COMPLETED_AT],
      ["on_completion", 1, null],
    ] as const)(
      "refuses to reopen an %s milestone: 409 PROJECT_MILESTONE_INVOICED, until it is unlinked",
      async (invoiceTrigger, index, handledAt) => {
        const { milestone, invoice } = await insertInvoiced(index);
        expect(milestone.invoiceTrigger).toBe(invoiceTrigger);
        const before = await snapshot();

        expectProblem(await reopen(milestone.id), "PROJECT_MILESTONE_INVOICED", 409);
        expect(await snapshot()).toEqual(before);

        await app.get(ProjectsService, { strict: false }).unlinkInvoice(db, ownerA.id, invoice.id);
        const res = await reopen(milestone.id);

        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ status: "pending", invoiceId: null });
        expect(await reload(milestone.id)).toMatchObject({ autoInvoiceHandledAt: handledAt });
      },
    );

    it("completes an invoiced milestone, and shows its invoiceId on every route", async () => {
      const { project, first } = await insertActive();
      const { invoice } = await insertInvoice(db, ownerA.id, clientA.id, { projectId: project.id });
      await db
        .update(milestones)
        .set({ invoiceId: invoice.id, autoInvoiceHandledAt: COMPLETED_AT })
        .where(eq(milestones.id, first.id));

      const reopened = await reopen(first.id);
      const completed = await complete(first.id);

      expect(reopened.status).toBe(200);
      expect(reopened.body).toMatchObject({ status: "pending", invoiceId: invoice.id });
      expect(completed.status).toBe(200);
      expect(completed.body).toMatchObject({ status: "completed", invoiceId: invoice.id });
      expect((await getProject(project.id)).schedule.milestones).toEqual([
        expect.objectContaining({ id: first.id, invoiceId: invoice.id }),
        expect.objectContaining({ invoiceId: null }),
      ]);
      expect(await reload(first.id)).toMatchObject({ autoInvoiceHandledAt: COMPLETED_AT });
    });
  });

  // §9 row 12
  it("waits for a schedule edit, then completes the edited milestone", async () => {
    const { project, first } = await insertActive();

    const [res] = await whileLocked(
      project.id,
      () => [complete(first.id).then((response) => response)],
      (tx) =>
        tx
          .update(milestones)
          .set({ title: "Changed", position: 5 })
          .where(eq(milestones.id, first.id)),
    );

    expect(res!.status).toBe(200);
    expect(res!.body).toMatchObject({ title: "Changed", position: 5, status: "completed" });
    expect(await reload(first.id)).toMatchObject({ title: "Changed", status: "completed" });
    expect(await activity()).toEqual([
      expect.objectContaining({ data: { milestoneId: first.id, position: 5 } }),
    ]);
  });

  // §9 row 13
  it("waits for a schedule edit that removes the milestone, then answers 404", async () => {
    const { project, first } = await insertActive();

    const [res] = await whileLocked(
      project.id,
      () => [complete(first.id).then((response) => response)],
      (tx) => tx.delete(milestones).where(eq(milestones.id, first.id)),
    );

    expectProblem(res!, "NOT_FOUND", 404);
    expect(res!.body.detail).toBe("Milestone not found.");
    expect(await activity()).toEqual([]);
  });

  it("rolls back when the activity write fails, and the same key can retry", async () => {
    const { first } = await insertActive();
    const before = await snapshot();
    vi.spyOn(app.get(ActivityRecorder, { strict: false }), "record").mockRejectedValueOnce(
      new Error("activity write failed"),
    );

    expect((await complete(first.id, "retry")).status).toBe(500);
    expect(await snapshot()).toEqual(before);

    const retried = await complete(first.id, "retry");
    expect(retried.status).toBe(200);
    expect(retried.body).toMatchObject({ status: "completed" });
  });

  it("answers 404 for an unknown milestone and 422 for a malformed id", async () => {
    for (const act of [complete, reopen]) {
      expectProblem(await act(randomUUID()), "NOT_FOUND", 404);
      expectProblem(await act("not-a-uuid"), "VALIDATION_FAILED", 422);
    }
  });

  // §9 row 25
  it("hides another owner's milestones and leaves them unchanged", async () => {
    const { first, second } = await insertActive();
    await complete(second.id).expect(200);
    const before = await snapshot();
    const completeRoute = {
      method: "post" as const,
      path: (id: string) => `/milestones/${id}/complete`,
      headers: { "Idempotency-Key": randomUUID() },
    };
    const reopenRoute = {
      method: "post" as const,
      path: (id: string) => `/milestones/${id}/reopen`,
    };

    for (const id of [first.id, second.id]) {
      await expectOwnerIsolation(app, tokenB, id, [completeRoute, reopenRoute]);
    }

    expect(await snapshot()).toEqual(before);
  });
});

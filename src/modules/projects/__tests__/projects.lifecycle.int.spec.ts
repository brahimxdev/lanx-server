import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { asc, eq, sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityRecorder, activityEvents } from "@/core/activity/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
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
import { milestones, projects } from "../projects.tables.js";

const NOW = new Date("2027-01-04T10:00:00.000Z");
const COMPLETED_AT = new Date("2027-01-02T09:00:00.000Z");
const ARCHIVED_AT = new Date("2027-01-03T09:00:00.000Z");

const ACTIONS = ["complete", "reopen", "archive", "restore"] as const;
type Action = (typeof ACTIONS)[number];

const completedMilestones = () =>
  buildMilestones().map((item) => ({
    ...item,
    status: "completed" as const,
    completedAt: COMPLETED_AT,
  }));

// TRD §5 project table, §9 rows 14, 20, 22
describe("Project actions", () => {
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
  const act = (id: string, action: Action) =>
    http().post(`/projects/${id}/${action}`).set(authHeader(tokenA));
  const reopenMilestone = (id: string) =>
    http().post(`/milestones/${id}/reopen`).set(authHeader(tokenA));

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  const reload = async (id: string) => {
    const [row] = await db.select().from(projects).where(eq(projects.id, id));
    return row;
  };
  const activity = () => db.select().from(activityEvents).orderBy(asc(activityEvents.id));
  const snapshot = async () => ({
    projects: await db.select().from(projects).orderBy(asc(projects.id)),
    milestones: await db.select().from(milestones).orderBy(asc(milestones.id)),
    activity: await activity(),
  });

  const insertReady = () =>
    insertProject(db, ownerA.id, clientA.id, { milestones: completedMilestones() });

  const PROJECTS = {
    active: () => insertReady(),
    completed: () =>
      insertCompletedProject(db, ownerA.id, clientA.id, { completedAt: COMPLETED_AT }),
    "archived (never completed)": () =>
      insertArchivedProject(db, ownerA.id, clientA.id, { archivedAt: ARCHIVED_AT }),
    "archived (was completed)": () =>
      insertArchivedProject(db, ownerA.id, clientA.id, {
        archivedAt: ARCHIVED_AT,
        completedAt: COMPLETED_AT,
      }),
  };
  type Start = keyof typeof PROJECTS;

  it.each<[Start, Action, object, string]>([
    [
      "active",
      "complete",
      { status: "completed", completedAt: NOW, archivedAt: null },
      "project.completed",
    ],
    [
      "completed",
      "reopen",
      { status: "active", completedAt: null, archivedAt: null },
      "project.reopened",
    ],
    [
      "active",
      "archive",
      { status: "archived", completedAt: null, archivedAt: NOW },
      "project.archived",
    ],
    [
      "completed",
      "archive",
      { status: "archived", completedAt: COMPLETED_AT, archivedAt: NOW },
      "project.archived",
    ],
    [
      "archived (never completed)",
      "restore",
      { status: "active", completedAt: null, archivedAt: null },
      "project.restored",
    ],
    [
      "archived (was completed)",
      "restore",
      { status: "completed", completedAt: COMPLETED_AT, archivedAt: null },
      "project.restored",
    ],
  ])("%s + %s: changes it and records one activity", async (start, action, expected, recorded) => {
    const { project } = await PROJECTS[start]();
    const { milestones: before } = await snapshot();

    const res = await act(project.id, action);

    expect(res.status).toBe(200);
    expect(await reload(project.id)).toMatchObject(expected);
    const read = await http().get(`/projects/${project.id}`).set(authHeader(tokenA));
    expect(res.body).toEqual(read.body);
    expect((await snapshot()).milestones).toEqual(before);
    expect(await activity()).toEqual([
      expect.objectContaining({
        ownerId: ownerA.id,
        subjectType: "project",
        subjectId: project.id,
        action: recorded,
        actor: "owner",
      }),
    ]);
  });

  it.each<[Start, Action]>([
    ["completed", "complete"],
    ["active", "reopen"],
    ["active", "restore"],
    ["completed", "restore"],
    ["archived (never completed)", "archive"],
    ["archived (was completed)", "archive"],
  ])("%s + %s: answers 200 unchanged", async (start, action) => {
    const { project } = await PROJECTS[start]();
    const before = await snapshot();

    const res = await act(project.id, action);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: project.id, status: project.status });
    expect(await snapshot()).toEqual(before);
    expect(before.activity).toEqual([]);
  });

  // §9 row 20
  it.each<[Start, Action]>([
    ["archived (never completed)", "complete"],
    ["archived (was completed)", "complete"],
    ["archived (never completed)", "reopen"],
    ["archived (was completed)", "reopen"],
  ])("%s + %s: 409 PROJECT_INVALID_STATE", async (start, action) => {
    const { project } = await PROJECTS[start]();
    const before = await snapshot();

    expectProblem(await act(project.id, action), "PROJECT_INVALID_STATE", 409);

    expect(await snapshot()).toEqual(before);
  });

  // §9 row 20
  it.each<Start>(["completed", "archived (never completed)", "archived (was completed)"])(
    "%s: refuses edit and delete with 409 PROJECT_INVALID_STATE",
    async (start) => {
      const { project } = await PROJECTS[start]();
      const before = await snapshot();
      const path = `/projects/${project.id}`;

      const edited = await http().patch(path).set(authHeader(tokenA)).send({ title: "Changed" });
      const deleted = await http().delete(path).set(authHeader(tokenA));

      expectProblem(edited, "PROJECT_INVALID_STATE", 409);
      expectProblem(deleted, "PROJECT_INVALID_STATE", 409);
      expect(await snapshot()).toEqual(before);
    },
  );

  it("refuses to complete with a pending milestone: 409 PROJECT_MILESTONES_INCOMPLETE", async () => {
    const [first, second] = completedMilestones();
    const { project } = await insertProject(db, ownerA.id, clientA.id, {
      milestones: [first!, { ...second!, status: "pending", completedAt: null }],
    });
    const before = await snapshot();

    expectProblem(await act(project.id, "complete"), "PROJECT_MILESTONES_INCOMPLETE", 409);

    expect(await snapshot()).toEqual(before);
  });

  it("archives a project with pending milestones and restores it to active", async () => {
    const { project } = await insertProject(db, ownerA.id, clientA.id);

    const archived = await act(project.id, "archive");
    expect(archived.status).toBe(200);
    expect(archived.body).toMatchObject({
      status: "archived",
      archivedAt: NOW.toISOString(),
      progress: { completedMilestones: 0, totalMilestones: 2 },
    });

    const restored = await act(project.id, "restore");
    expect(restored.status).toBe(200);
    expect(restored.body).toMatchObject({ status: "active", completedAt: null, archivedAt: null });
  });

  // §9 row 22
  it("gives a completed project its original completedAt back after archive and restore", async () => {
    const { project } = await insertReady();
    await act(project.id, "complete").expect(200);
    clock.advance(60_000);
    await act(project.id, "archive").expect(200);
    clock.advance(60_000);

    const restored = await act(project.id, "restore");

    expect(restored.status).toBe(200);
    expect(restored.body).toMatchObject({
      status: "completed",
      completedAt: NOW.toISOString(),
      archivedAt: null,
    });
    expect((await activity()).map(({ action }) => action)).toEqual([
      "project.completed",
      "project.archived",
      "project.restored",
    ]);
  });

  // §9 row 14
  describe("complete races a milestone reopen", () => {
    // Postgres grants a contended row lock in arrival order, so the second request is only sent once the first is waiting.
    const race = async (
      projectId: string,
      first: () => request.Test,
      second: () => request.Test,
    ): Promise<[request.Response, request.Response]> => {
      const waiting = async (count: number) => {
        await vi.waitFor(async () => {
          const { rows } = await db.execute<{ waiting: number }>(
            sql`select count(*)::int as waiting from pg_stat_activity
                where datname = current_database() and wait_event_type = 'Lock'`,
          );
          expect(rows[0]!.waiting).toBe(count);
        });
      };
      const { responses } = await db.transaction(async (tx) => {
        await tx.select().from(projects).where(eq(projects.id, projectId)).for("update");
        const a = first().then((res) => res);
        await waiting(1);
        const b = second().then((res) => res);
        await waiting(2);
        return { responses: Promise.all([a, b]) };
      });
      return responses;
    };

    it("complete first: the reopen gets 409 PROJECT_INVALID_STATE", async () => {
      const { project, milestones: rows } = await insertReady();

      const [completed, reopened] = await race(
        project.id,
        () => act(project.id, "complete"),
        () => reopenMilestone(rows[0]!.id),
      );

      expect(completed.status).toBe(200);
      expectProblem(reopened, "PROJECT_INVALID_STATE", 409);
      const after = await snapshot();
      expect(after.projects[0]).toMatchObject({ status: "completed" });
      expect(after.milestones.map(({ status }) => status)).toEqual(["completed", "completed"]);
      expect(after.activity.map(({ action }) => action)).toEqual(["project.completed"]);
    });

    it("reopen first: the complete gets 409 PROJECT_MILESTONES_INCOMPLETE", async () => {
      const { project, milestones: rows } = await insertReady();

      const [reopened, completed] = await race(
        project.id,
        () => reopenMilestone(rows[0]!.id),
        () => act(project.id, "complete"),
      );

      expect(reopened.status).toBe(200);
      expectProblem(completed, "PROJECT_MILESTONES_INCOMPLETE", 409);
      expect(await reload(project.id)).toMatchObject({ status: "active", completedAt: null });
      expect((await activity()).map(({ action }) => action)).toEqual(["milestone.reopened"]);
    });
  });

  it("counts two concurrent completions once", async () => {
    const { project } = await insertReady();
    const lock = vi.spyOn(app.get(ProjectsRepository, { strict: false }), "lockForOwner");

    const { pending } = await db.transaction(async (tx) => {
      await tx.select().from(projects).where(eq(projects.id, project.id)).for("update");
      const sent = [1, 2].map(() => act(project.id, "complete").then((res) => res));
      await vi.waitFor(() => expect(lock).toHaveBeenCalledTimes(2));
      return { pending: Promise.all(sent) };
    });
    const responses = await pending;

    expect(responses.map(({ status }) => status)).toEqual([200, 200]);
    expect(responses[0]!.body).toEqual(responses[1]!.body);
    expect(await activity()).toHaveLength(1);
  });

  it("rolls back when the activity write fails", async () => {
    const { project } = await insertReady();
    const before = await snapshot();
    vi.spyOn(app.get(ActivityRecorder, { strict: false }), "record").mockRejectedValueOnce(
      new Error("activity write failed"),
    );

    expect((await act(project.id, "complete")).status).toBe(500);

    expect(await snapshot()).toEqual(before);
  });

  it("writes no outbox message", async () => {
    const { project } = await insertReady();

    for (const action of ["complete", "archive", "restore", "reopen"] as const) {
      await act(project.id, action).expect(200);
    }

    const { rows } = await db.execute<{ topic: string }>(
      sql`select topic from nest_outbox.messages`,
    );
    expect(rows).toEqual([]);
  });

  it.each(ACTIONS)("%s: 404 for an unknown project, 422 for a malformed id", async (action) => {
    expectProblem(await act(randomUUID(), action), "NOT_FOUND", 404);
    expectProblem(await act("not-a-uuid", action), "VALIDATION_FAILED", 422);
  });

  it("hides another owner's projects and leaves them unchanged", async () => {
    const owned = await Promise.all(Object.values(PROJECTS).map((insert) => insert()));
    const before = await snapshot();
    const routes = ACTIONS.map((action) => ({
      method: "post" as const,
      path: (id: string) => `/projects/${id}/${action}`,
    }));

    for (const { project } of owned) {
      await expectOwnerIsolation(app, tokenB, project.id, routes);
    }

    expect(await snapshot()).toEqual(before);
  });
});

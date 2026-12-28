import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { activityEvents } from "@/core/activity/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import { invoices } from "@/modules/invoices/invoices.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertSignedContract } from "../../../../test/factories/contracts.js";
import { insertInvoice, insertVoidInvoice } from "../../../../test/factories/invoices.js";
import {
  buildMilestones,
  type InsertedProject,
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
import { ProjectsService } from "../projects.service.js";
import { milestones, projects } from "../projects.tables.js";

// TRD §9 rows 20, 21, 25
describe("Delete projects", () => {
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

  const http = () => request(app.getHttpServer());
  const deleteProject = (id: string) => http().delete(`/projects/${id}`).set(authHeader(tokenA));

  const recordActivity = (projectId: string) =>
    db.insert(activityEvents).values({
      ownerId: ownerA.id,
      subjectType: "project",
      subjectId: projectId,
      action: "project.created",
      actor: "owner",
      occurredAt: new Date(),
    });

  const storedFor = async (projectId: string) => ({
    projects: await db.select().from(projects).where(eq(projects.id, projectId)),
    milestones: await db.select().from(milestones).where(eq(milestones.projectId, projectId)),
    activity: await db.select().from(activityEvents).where(eq(activityEvents.subjectId, projectId)),
  });

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  it("deletes an untouched manual project with its milestones and activity: 204", async () => {
    const { project } = await insertProject(db, ownerA.id, clientA.id);
    const { project: other } = await insertProject(db, ownerA.id, clientA.id);
    await recordActivity(project.id);
    await recordActivity(other.id);
    const otherBefore = await storedFor(other.id);

    const res = await deleteProject(project.id);

    expect(res.status).toBe(204);
    expect(res.text).toBe("");
    expect(await storedFor(project.id)).toEqual({ projects: [], milestones: [], activity: [] });
    expect(await storedFor(other.id)).toEqual(otherBefore);
    expectProblem(await deleteProject(project.id), "NOT_FOUND", 404);
  });

  // §9 rows 20 and 21
  it.each<[string, () => Promise<InsertedProject>, RegExp]>([
    [
      "a contract-based project",
      async () => {
        const { contract } = await insertSignedContract(db, ownerA.id, clientA.id);
        return insertProject(db, ownerA.id, clientA.id, { contractId: contract.id });
      },
      /contract.*Archive it/,
    ],
    [
      "a project with a completed milestone",
      () => {
        const [first, ...rest] = buildMilestones();
        return insertProject(db, ownerA.id, clientA.id, {
          milestones: [{ ...first!, status: "completed", completedAt: new Date() }, ...rest],
        });
      },
      /completed milestone.*Archive it/,
    ],
    [
      "a completed project",
      () => insertCompletedProject(db, ownerA.id, clientA.id),
      /completed project/,
    ],
    [
      "an archived project",
      () => insertArchivedProject(db, ownerA.id, clientA.id),
      /archived project/,
    ],
  ])("refuses %s: 409 PROJECT_INVALID_STATE", async (_label, insert, detail) => {
    const { project } = await insert();
    await recordActivity(project.id);
    const before = await storedFor(project.id);

    const res = await deleteProject(project.id);

    expectProblem(res, "PROJECT_INVALID_STATE", 409);
    expect(res.body.detail).toMatch(detail);
    expect(await storedFor(project.id)).toEqual(before);
  });

  // 07 TRD §9 row 16
  it("refuses a project with an invoiced milestone until its draft is unlinked and deleted", async () => {
    const { project, milestones: rows } = await insertProject(db, ownerA.id, clientA.id);
    const { invoice } = await insertInvoice(db, ownerA.id, clientA.id, { projectId: project.id });
    const service = app.get(ProjectsService, { strict: false });
    await service.linkInvoice(db, ownerA.id, rows[0]!.id, invoice.id);
    await recordActivity(project.id);
    const before = await storedFor(project.id);

    const res = await deleteProject(project.id);

    expectProblem(res, "PROJECT_INVALID_STATE", 409);
    expect(res.body.detail).toMatch(/with an invoice.*Archive it/);
    expect(await storedFor(project.id)).toEqual(before);

    await service.unlinkInvoice(db, ownerA.id, invoice.id);
    await db.delete(invoices).where(eq(invoices.id, invoice.id));
    expect((await deleteProject(project.id)).status).toBe(204);
  });

  it("refuses a project that only has a voided invoice, and keeps its activity", async () => {
    const { project } = await insertProject(db, ownerA.id, clientA.id);
    await insertVoidInvoice(db, ownerA.id, clientA.id, { projectId: project.id });
    await recordActivity(project.id);
    const before = await storedFor(project.id);

    const res = await deleteProject(project.id);

    expectProblem(res, "PROJECT_INVALID_STATE", 409);
    expect(res.body.detail).toMatch(/with an invoice.*Archive it/);
    expect(await storedFor(project.id)).toEqual(before);
  });

  it("answers 404 for an unknown project and 422 for a malformed id", async () => {
    expectProblem(await deleteProject(randomUUID()), "NOT_FOUND", 404);
    expectProblem(await deleteProject("not-a-uuid"), "VALIDATION_FAILED", 422);
  });

  // §9 row 25
  it("hides another owner's project and keeps it", async () => {
    const { project } = await insertProject(db, ownerA.id, clientA.id);
    await recordActivity(project.id);
    const before = await storedFor(project.id);

    await expectOwnerIsolation(app, tokenB, project.id, [
      { method: "delete", path: (id) => `/projects/${id}` },
    ]);

    expect(await storedFor(project.id)).toEqual(before);
  });
});

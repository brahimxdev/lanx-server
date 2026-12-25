import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { asc, eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { activityEvents } from "@/core/activity/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import { contracts } from "@/modules/contracts/contracts.tables.js";
import { files } from "@/modules/files/files.tables.js";
import { type UserRow, users } from "@/modules/users/users.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertSignedContract } from "../../../../test/factories/contracts.js";
import { insertReadyFile } from "../../../../test/factories/files.js";
import {
  insertArchivedProject,
  insertCompletedProject,
  insertProject,
} from "../../../../test/factories/projects.js";
import { insertVerifiedUser } from "../../../../test/factories/users.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import { expectOwnerIsolation, type OwnedRoute } from "../../../../test/helpers/ownership.js";
import { createProjectsTestApp } from "../../../../test/helpers/projects-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";
import type { ListProjectsResponse } from "../projects.schemas.js";
import { milestones, projects } from "../projects.tables.js";

const PROJECT_ROUTES: readonly OwnedRoute[] = [
  { method: "get", path: (id) => `/projects/${id}` },
  { method: "get", path: (id) => `/projects/${id}/activity` },
  { method: "patch", path: (id) => `/projects/${id}`, body: { title: "Hijacked" } },
  { method: "post", path: (id) => `/projects/${id}/complete` },
  { method: "post", path: (id) => `/projects/${id}/reopen` },
  { method: "post", path: (id) => `/projects/${id}/archive` },
  { method: "post", path: (id) => `/projects/${id}/restore` },
  { method: "delete", path: (id) => `/projects/${id}` },
];

const MILESTONE_ROUTES: readonly OwnedRoute[] = [
  {
    method: "post",
    path: (id) => `/milestones/${id}/complete`,
    headers: { "Idempotency-Key": randomUUID() },
  },
  { method: "post", path: (id) => `/milestones/${id}/reopen` },
];

// TRD §9 rows 25, 26
describe("Project ownership isolation", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let ownerA: UserRow;
  let ownerB: UserRow;
  let clientA: ClientRow;
  let clientB: ClientRow;
  let tokenA: string;
  let tokenB: string;

  const http = () => request(app.getHttpServer());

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
    ownerA = await insertVerifiedUser(db);
    ownerB = await insertVerifiedUser(db);
    clientA = await insertClient(db, ownerA.id);
    clientB = await insertClient(db, ownerB.id);
    tokenA = await issueAccessToken(app, ownerA.id);
    tokenB = await issueAccessToken(app, ownerB.id);
  });

  const reload = async (id: string) => ({
    project: (await db.select().from(projects).where(eq(projects.id, id)))[0],
    milestones: await db
      .select()
      .from(milestones)
      .where(eq(milestones.projectId, id))
      .orderBy(asc(milestones.position)),
  });

  // §9 row 25
  describe("`:id` routes", () => {
    const states = [
      ["active", () => insertProject(db, ownerA.id, clientA.id)],
      ["completed", () => insertCompletedProject(db, ownerA.id, clientA.id)],
      ["archived", () => insertArchivedProject(db, ownerA.id, clientA.id)],
    ] as const;

    it.each(states)(
      "answers 404 NOT_FOUND to B on every project route for A's %s project, and leaves it unchanged",
      async (_status, insert) => {
        const { project } = await insert();
        const before = await reload(project.id);

        await expectOwnerIsolation(app, tokenB, project.id, PROJECT_ROUTES);

        expect(await reload(project.id)).toEqual(before);
        expect(await db.$count(activityEvents)).toBe(0);
      },
    );

    it.each(states)(
      "answers 404 NOT_FOUND to B on every milestone route for A's %s project, and leaves it unchanged",
      async (_status, insert) => {
        const { project, milestones: rows } = await insert();
        const before = await reload(project.id);

        for (const { id } of rows) {
          await expectOwnerIsolation(app, tokenB, id, MILESTONE_ROUTES);
        }

        expect(await reload(project.id)).toEqual(before);
        expect(await db.$count(activityEvents)).toBe(0);
      },
    );

    it("fails when a route answers anything but 404 (the owner's own token gets 200)", async () => {
      const { project, milestones: rows } = await insertProject(db, ownerA.id, clientA.id);

      await expect(expectOwnerIsolation(app, tokenA, project.id, PROJECT_ROUTES)).rejects.toThrow(
        /GET \/projects\/.+ status/,
      );
      await expect(
        expectOwnerIsolation(app, tokenA, rows[0]?.id ?? "", MILESTONE_ROUTES),
      ).rejects.toThrow(/POST \/milestones\/.+ status/);
    });
  });

  // §9 row 25
  describe("another owner's client as clientId", () => {
    it("answers 404 NOT_FOUND to B's create and stores nothing", async () => {
      const res = await http()
        .post("/projects")
        .set(authHeader(tokenB))
        .send({
          clientId: clientA.id,
          title: "Hijacked",
          currency: "USD",
          schedule: {
            billingType: "fixed",
            totalAmount: 1000,
            milestones: [{ title: "All of it", amount: 1000 }],
          },
        });

      expect(res.status).toBe(404);
      expect(res.body).toMatchObject({ errorCode: "NOT_FOUND" });
      expect(await db.$count(projects)).toBe(0);
    });

    it("answers 404 NOT_FOUND to B's update of its own project and leaves it unchanged", async () => {
      const { project } = await insertProject(db, ownerB.id, clientB.id);
      const before = await reload(project.id);

      const res = await http()
        .patch(`/projects/${project.id}`)
        .set(authHeader(tokenB))
        .send({ clientId: clientA.id });

      expect(res.status).toBe(404);
      expect(res.body).toMatchObject({ errorCode: "NOT_FOUND" });
      expect(await reload(project.id)).toEqual(before);
    });
  });

  // §9 row 25
  describe("list and search", () => {
    const listAs = async (token: string, query: Record<string, string>) => {
      const res = await http().get("/projects").query(query).set(authHeader(token));
      expect(res.status).toBe(200);
      return (res.body as ListProjectsResponse).data.map(({ id }) => id);
    };

    it("returns none of A's projects to B, with or without filters", async () => {
      const { contract } = await insertSignedContract(db, ownerA.id, clientA.id);
      const { project: a } = await insertProject(db, ownerA.id, clientA.id, {
        title: "Ownership Probe",
        contractId: contract.id,
      });
      const { project: b } = await insertProject(db, ownerB.id, clientB.id, { title: "B's Own" });

      expect(await listAs(tokenB, {})).toEqual([b.id]);
      expect(await listAs(tokenB, { status: "active" })).toEqual([b.id]);
      for (const query of [
        { clientId: clientA.id },
        { contractId: contract.id },
        { q: "Ownership Probe" },
      ]) {
        expect(await listAs(tokenB, query)).toEqual([]);
        expect(await listAs(tokenA, query)).toEqual([a.id]);
      }
    });
  });

  // §9 row 26
  describe("owner deleted", () => {
    it("refuses to delete a contract that has a project, then deletes projects, contracts, files and the user in order", async () => {
      const { contract } = await insertSignedContract(db, ownerA.id, clientA.id);
      const pdf = await insertReadyFile(db, ownerA.id, "contract_pdf", {
        attachedToType: "contract",
        attachedToId: contract.id,
      });
      await db
        .update(contracts)
        .set({ signedPdfFileId: pdf.id })
        .where(eq(contracts.id, contract.id));
      const { project } = await insertProject(db, ownerA.id, clientA.id, {
        contractId: contract.id,
      });
      await insertCompletedProject(db, ownerA.id, clientA.id);
      await db.insert(activityEvents).values({
        ownerId: ownerA.id,
        subjectType: "project",
        subjectId: project.id,
        action: "project.created_from_contract",
        actor: "system",
        occurredAt: new Date(),
      });
      const { project: bProject } = await insertProject(db, ownerB.id, clientB.id);
      const bBefore = await reload(bProject.id);

      await expect(
        db.delete(contracts).where(eq(contracts.ownerId, ownerA.id)),
      ).rejects.toMatchObject({ cause: { code: "23503", table: "projects" } });

      await db.delete(projects).where(eq(projects.ownerId, ownerA.id));
      await db.delete(contracts).where(eq(contracts.ownerId, ownerA.id));
      await db.delete(files).where(eq(files.ownerId, ownerA.id));
      await db.delete(users).where(eq(users.id, ownerA.id));

      for (const table of [projects, milestones, contracts, files, activityEvents]) {
        expect(await db.$count(table, eq(table.ownerId, ownerA.id))).toBe(0);
      }
      expect(await reload(bProject.id)).toEqual(bBefore);
    });
  });
});

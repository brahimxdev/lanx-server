import type { INestApplication } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { asc, desc, eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeCursor } from "@/core/http/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertArchivedClient, insertClient } from "../../../../test/factories/clients.js";
import { insertSignedContract } from "../../../../test/factories/contracts.js";
import {
  buildMilestones,
  insertArchivedProject,
  insertCompletedProject,
  insertProject,
} from "../../../../test/factories/projects.js";
import { insertUser } from "../../../../test/factories/users.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import { createProjectsTestApp } from "../../../../test/helpers/projects-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";
import { PROJECT_SORTS, type ProjectSort } from "../projects.schemas.js";
import { projects } from "../projects.tables.js";

type Query = Record<string, string | number>;

interface ListItem {
  id: string;
  title: string;
  clientName: string;
  progress: { completedMilestones: number; totalMilestones: number; completedAmount: number };
}

// TRD §9 rows 25, 28
describe("List and search projects", () => {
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
    clientA = await insertClient(db, ownerA.id, { companyName: "Acme Ltd" });
    tokenA = await issueAccessToken(app, ownerA.id);
    tokenB = await issueAccessToken(app, ownerB.id);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const http = () => request(app.getHttpServer());
  const list = (query: Query = {}, as = tokenA) =>
    http().get("/projects").query(query).set(authHeader(as));

  const listAll = async (query: Query, as = tokenA) => {
    const ids: string[] = [];
    const pageSizes: number[] = [];
    let cursor: string | null | undefined;
    do {
      const res = await list(cursor ? { ...query, cursor } : query, as);
      expect(res.status).toBe(200);
      ids.push(...res.body.data.map((p: ListItem) => p.id));
      pageSizes.push(res.body.data.length);
      cursor = res.body.nextCursor;
      expect(pageSizes.length).toBeLessThan(200);
    } while (cursor);
    return { ids, pageSizes };
  };

  const expectedOrder = async (ownerId: string, sort: ProjectSort) => {
    const rows = await db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.ownerId, ownerId))
      .orderBy(sort === "createdAt" ? asc(projects.id) : desc(projects.id));
    return rows.map((r) => r.id);
  };

  const titlesOf = (res: request.Response) => res.body.data.map((p: ListItem) => p.title).sort();

  it.each(PROJECT_SORTS.map((sort) => [sort] as [ProjectSort]))(
    "pages 60 projects with limit=25 sorted by %s, every row once and in order",
    async (sort) => {
      for (let i = 0; i < 60; i++) await insertProject(db, ownerA.id, clientA.id);

      const { ids, pageSizes } = await listAll({ sort, limit: 25 });

      expect(pageSizes).toEqual([25, 25, 10]);
      expect(ids).toEqual(await expectedOrder(ownerA.id, sort));
    },
  );

  it("defaults to newest first with 25 per page", async () => {
    for (let i = 0; i < 30; i++) await insertProject(db, ownerA.id, clientA.id);

    const res = await list();

    expect(res.status).toBe(200);
    expect(res.body.nextCursor).toEqual(expect.any(String));
    const newest = (await expectedOrder(ownerA.id, "-createdAt")).slice(0, 25);
    expect(res.body.data.map((p: ListItem) => p.id)).toEqual(newest);
  });

  it("returns the list item shape with the client's name and progress", async () => {
    const [deposit, delivery] = buildMilestones();
    const { project } = await insertProject(db, ownerA.id, clientA.id, {
      milestones: [{ ...deposit!, status: "completed", completedAt: new Date() }, { ...delivery! }],
    });

    const res = await list();

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      data: [
        {
          id: project.id,
          status: "active",
          clientId: clientA.id,
          clientName: "Acme Ltd",
          contractId: null,
          title: project.title,
          currency: "USD",
          totalAmount: 190000,
          progress: { completedMilestones: 1, totalMilestones: 2, completedAmount: 90000 },
          completedAt: null,
          archivedAt: null,
          createdAt: project.createdAt.toISOString(),
          updatedAt: project.updatedAt.toISOString(),
        },
      ],
      nextCursor: null,
    });
  });

  it("gives each project its own progress", async () => {
    await insertProject(db, ownerA.id, clientA.id, { title: "Pending" });
    await insertCompletedProject(db, ownerA.id, clientA.id, { title: "Done" });

    const res = await list();

    const progress = Object.fromEntries(
      res.body.data.map((p: ListItem) => [p.title, p.progress] as const),
    );
    expect(progress).toEqual({
      Pending: { completedMilestones: 0, totalMilestones: 2, completedAmount: 0 },
      Done: { completedMilestones: 2, totalMilestones: 2, completedAmount: 190000 },
    });
  });

  it("runs the same number of queries whatever the page size", async () => {
    for (let i = 0; i < 10; i++) {
      const client = await insertClient(db, ownerA.id);
      await insertProject(db, ownerA.id, client.id);
    }
    await list({ limit: 1 });
    const queries = vi.spyOn(db.$client, "query");
    const countFor = async (limit: number) => {
      queries.mockClear();
      const res = await list({ limit });
      expect(res.body.data).toHaveLength(limit);
      return queries.mock.calls.length;
    };

    const small = await countFor(1);
    const large = await countFor(10);

    expect(small).toBeGreaterThanOrEqual(3);
    expect(large).toBe(small);
  });

  it("names an archived client and a person client", async () => {
    const archived = await insertArchivedClient(db, ownerA.id, { companyName: "Gone Co" });
    const person = await insertClient(db, ownerA.id, {
      companyName: null,
      firstName: "Ada",
      lastName: "Obi",
    });
    await insertProject(db, ownerA.id, archived.id, { title: "Old work" });
    await insertProject(db, ownerA.id, person.id, { title: "Portrait" });

    const res = await list();

    const names = Object.fromEntries(
      res.body.data.map((p: ListItem) => [p.title, p.clientName] as const),
    );
    expect(names).toEqual({ "Old work": "Gone Co", Portrait: "Ada Obi" });
  });

  it("filters by status, and includes archived projects without it", async () => {
    await insertProject(db, ownerA.id, clientA.id, { title: "Active" });
    await insertCompletedProject(db, ownerA.id, clientA.id, { title: "Completed" });
    await insertArchivedProject(db, ownerA.id, clientA.id, { title: "Archived" });

    expect(titlesOf(await list({ status: "active" }))).toEqual(["Active"]);
    expect(titlesOf(await list({ status: "completed" }))).toEqual(["Completed"]);
    expect(titlesOf(await list({ status: "archived" }))).toEqual(["Archived"]);
    expect(titlesOf(await list())).toEqual(["Active", "Archived", "Completed"]);
  });

  it("filters by client", async () => {
    const other = await insertClient(db, ownerA.id, { companyName: "Beta Co" });
    await insertProject(db, ownerA.id, clientA.id, { title: "For Acme" });
    await insertProject(db, ownerA.id, other.id, { title: "For Beta" });

    const res = await list({ clientId: other.id });

    expect(titlesOf(res)).toEqual(["For Beta"]);
    expect(res.body.data[0].clientName).toBe("Beta Co");
  });

  it("finds the project of a contract", async () => {
    const { contract } = await insertSignedContract(db, ownerA.id, clientA.id);
    const { contract: unused } = await insertSignedContract(db, ownerA.id, clientA.id);
    const { project } = await insertProject(db, ownerA.id, clientA.id, { contractId: contract.id });
    await insertProject(db, ownerA.id, clientA.id);

    const res = await list({ contractId: contract.id });
    const none = await list({ contractId: unused.id });

    expect(res.body.data.map((p: ListItem) => p.id)).toEqual([project.id]);
    expect(res.body.data[0].contractId).toBe(contract.id);
    expect(none.body).toEqual({ data: [], nextCursor: null });
  });

  it("combines status, client and contract filters", async () => {
    const other = await insertClient(db, ownerA.id);
    const { contract } = await insertSignedContract(db, ownerA.id, clientA.id);
    const contractId = contract.id;
    await insertProject(db, ownerA.id, clientA.id, { title: "Match", contractId });
    await insertProject(db, ownerA.id, clientA.id, { title: "Manual" });

    const all = await list({ status: "active", clientId: clientA.id, contractId });
    const wrongStatus = await list({ status: "completed", contractId });
    const wrongClient = await list({ clientId: other.id, contractId });

    expect(titlesOf(all)).toEqual(["Match"]);
    expect(wrongStatus.body.data).toEqual([]);
    expect(wrongClient.body.data).toEqual([]);
  });

  it("searches the title only, case-insensitively", async () => {
    await insertProject(db, ownerA.id, clientA.id, { title: "Brand Refresh" });
    await insertProject(db, ownerA.id, clientA.id, { title: "Website", description: "brand" });

    expect(titlesOf(await list({ q: "brand" }))).toEqual(["Brand Refresh"]);
    expect(titlesOf(await list({ q: "  WEB  " }))).toEqual(["Website"]);
  });

  it("matches %, _ and \\ literally (§9 row 28)", async () => {
    for (const title of [
      "50% deposit",
      "500 units",
      "a_b test",
      "axb test",
      String.raw`back\slash`,
    ]) {
      await insertProject(db, ownerA.id, clientA.id, { title });
    }

    expect(titlesOf(await list({ q: "50%" }))).toEqual(["50% deposit"]);
    expect(titlesOf(await list({ q: "a_b" }))).toEqual(["a_b test"]);
    expect(titlesOf(await list({ q: "\\" }))).toEqual([String.raw`back\slash`]);
    expect(titlesOf(await list({ q: "%" }))).toEqual(["50% deposit"]);
  });

  it.each(PROJECT_SORTS.map((sort) => [sort] as [ProjectSort]))(
    "combines filters with search and pages through the result sorted by %s",
    async (sort) => {
      const other = await insertClient(db, ownerA.id);
      const matching: string[] = [];
      for (let i = 0; i < 7; i++) {
        const { project } = await insertProject(db, ownerA.id, clientA.id, {
          title: `Retainer ${i}`,
        });
        matching.push(project.id);
      }
      await insertProject(db, ownerA.id, other.id, { title: "Retainer elsewhere" });
      await insertCompletedProject(db, ownerA.id, clientA.id, { title: "Retainer done" });
      await insertProject(db, ownerA.id, clientA.id, { title: "Unrelated" });

      const { ids, pageSizes } = await listAll({
        q: "retainer",
        clientId: clientA.id,
        status: "active",
        sort,
        limit: 3,
      });

      expect(pageSizes).toEqual([3, 3, 1]);
      const order = await expectedOrder(ownerA.id, sort);
      expect(ids).toEqual(order.filter((id) => matching.includes(id)));
    },
  );

  it("never returns another owner's projects (§9 row 25)", async () => {
    const clientB = await insertClient(db, ownerB.id);
    const { contract } = await insertSignedContract(db, ownerA.id, clientA.id);
    await insertProject(db, ownerA.id, clientA.id, { contractId: contract.id });
    await insertProject(db, ownerA.id, clientA.id);
    const { project: ofB } = await insertProject(db, ownerB.id, clientB.id);

    expect((await listAll({ limit: 1 }, tokenB)).ids).toEqual([ofB.id]);
    expect((await listAll({ q: "brand" }, tokenB)).ids).toEqual([ofB.id]);

    for (const query of [{ clientId: clientA.id }, { contractId: contract.id }]) {
      const res = await list(query, tokenB);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ data: [], nextCursor: null });
    }

    const forged = encodeCursor("-createdAt", { id: "ffffffff-ffff-7fff-bfff-ffffffffffff" });
    const forgedRes = await list({ cursor: forged }, tokenB);
    expect(forgedRes.body.data.map((p: ListItem) => p.id)).toEqual([ofB.id]);
  });

  it("answers 400 INVALID_CURSOR for a malformed cursor or one made for the other sort", async () => {
    for (let i = 0; i < 2; i++) await insertProject(db, ownerA.id, clientA.id);
    const first = await list({ sort: "createdAt", limit: 1 });

    for (const cursor of ["not-a-cursor!", first.body.nextCursor]) {
      const res = await list({ sort: "-createdAt", cursor });
      expect(res.status).toBe(400);
      expect(res.body.errorCode).toBe("INVALID_CURSOR");
    }
  });

  it.each([
    [{ status: "pending" }],
    [{ clientId: "not-a-uuid" }],
    [{ contractId: "not-a-uuid" }],
    [{ q: "" }],
    [{ q: "x".repeat(101) }],
    [{ sort: "title" }],
    [{ limit: 0 }],
    [{ limit: 101 }],
    [{ unknown: "1" }],
  ])("rejects %j with 422", async (query) => {
    const res = await list(query);
    expect(res.status).toBe(422);
    expect(res.body.errorCode).toBe("VALIDATION_FAILED");
  });

  it("requires authentication", async () => {
    const res = await http().get("/projects");
    expect(res.status).toBe(401);
  });

  it("documents the list and activity responses in OpenAPI", () => {
    const document = SwaggerModule.createDocument(app, new DocumentBuilder().build());

    for (const path of ["/projects", "/projects/{id}/activity"]) {
      expect(document.paths[path]?.get?.responses["200"]).toHaveProperty([
        "content",
        "application/json",
        "schema",
      ]);
    }
  });
});

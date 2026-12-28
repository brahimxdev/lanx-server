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
import {
  insertInvoice,
  insertOpenInvoice,
  insertPaidInvoice,
  insertVoidInvoice,
} from "../../../../test/factories/invoices.js";
import { insertProject } from "../../../../test/factories/projects.js";
import { insertUser } from "../../../../test/factories/users.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import { createInvoicesTestApp } from "../../../../test/helpers/invoices-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";
import { INVOICE_SORTS, type InvoiceSort } from "../invoices.schemas.js";
import { invoices } from "../invoices.tables.js";

// 11 January in Kiritimati (UTC+14), 9 January in Pago Pago (UTC-11).
const NOW = new Date("2027-01-10T10:30:00.000Z");
const PAST = "2027-01-09";
const TODAY = "2027-01-10";

type Query = Record<string, string | number>;

interface ListItem {
  id: string;
  number: string;
  clientName: string;
  overdue: boolean;
}

// TRD §9 row 42
describe("List and search invoices", () => {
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
    ({ app, clock } = await createInvoicesTestApp(db));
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
    clientA = await insertClient(db, ownerA.id, { companyName: "Acme Ltd" });
    tokenA = await issueAccessToken(app, ownerA.id);
    tokenB = await issueAccessToken(app, ownerB.id);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const http = () => request(app.getHttpServer());
  const list = (query: Query = {}, as = tokenA) =>
    http().get("/invoices").query(query).set(authHeader(as));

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

  const expectedOrder = async (ownerId: string, sort: InvoiceSort) => {
    const rows = await db
      .select({ id: invoices.id })
      .from(invoices)
      .where(eq(invoices.ownerId, ownerId))
      .orderBy(sort === "createdAt" ? asc(invoices.id) : desc(invoices.id));
    return rows.map((r) => r.id);
  };

  const numbersOf = (res: request.Response) =>
    res.body.data.map((item: ListItem) => item.number).sort();

  it.each(INVOICE_SORTS.map((sort) => [sort] as [InvoiceSort]))(
    "pages 7 invoices with limit=3 sorted by %s, every row once and in order",
    async (sort) => {
      for (let i = 0; i < 7; i++) await insertInvoice(db, ownerA.id, clientA.id);

      const { ids, pageSizes } = await listAll({ sort, limit: 3 });

      expect(pageSizes).toEqual([3, 3, 1]);
      expect(ids).toEqual(await expectedOrder(ownerA.id, sort));
    },
  );

  it("defaults to newest first with 25 per page", async () => {
    for (let i = 0; i < 30; i++) await insertInvoice(db, ownerA.id, clientA.id);

    const res = await list();

    expect(res.status).toBe(200);
    expect(res.body.nextCursor).toEqual(expect.any(String));
    const newest = (await expectedOrder(ownerA.id, "-createdAt")).slice(0, 25);
    expect(res.body.data.map((item: ListItem) => item.id)).toEqual(newest);
  });

  it("returns the list item shape with the client's name", async () => {
    const { project } = await insertProject(db, ownerA.id, clientA.id);
    const { invoice } = await insertOpenInvoice(db, ownerA.id, clientA.id, {
      projectId: project.id,
      dueOn: PAST,
    });

    const res = await list();

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      data: [
        {
          id: invoice.id,
          number: invoice.number,
          status: "open",
          overdue: true,
          clientId: clientA.id,
          clientName: "Acme Ltd",
          projectId: project.id,
          currency: "USD",
          total: 204250,
          amountDue: 204250,
          dueOn: PAST,
          sentAt: invoice.sentAt?.toISOString(),
          paidAt: null,
          createdAt: invoice.createdAt.toISOString(),
          updatedAt: invoice.updatedAt.toISOString(),
        },
      ],
      nextCursor: null,
    });
  });

  it("names an archived client and a person client", async () => {
    const archived = await insertArchivedClient(db, ownerA.id, { companyName: "Gone Co" });
    const person = await insertClient(db, ownerA.id, {
      companyName: null,
      firstName: "Ada",
      lastName: "Obi",
    });
    await insertInvoice(db, ownerA.id, archived.id);
    await insertInvoice(db, ownerA.id, person.id);

    const res = await list({ sort: "createdAt" });

    expect(res.body.data.map((item: ListItem) => item.clientName)).toEqual(["Gone Co", "Ada Obi"]);
  });

  it("runs the same number of queries whatever the page size", async () => {
    for (let i = 0; i < 10; i++) {
      const client = await insertClient(db, ownerA.id);
      await insertInvoice(db, ownerA.id, client.id);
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

    expect(small).toBeGreaterThanOrEqual(3);
    expect(await countFor(10)).toBe(small);
  });

  it("filters by status, client and project", async () => {
    const other = await insertClient(db, ownerA.id);
    const { project } = await insertProject(db, ownerA.id, clientA.id);
    await insertInvoice(db, ownerA.id, clientA.id, { number: "DRAFT", projectId: project.id });
    await insertOpenInvoice(db, ownerA.id, other.id, { number: "OPEN" });
    await insertPaidInvoice(db, ownerA.id, clientA.id, { number: "PAID" });
    await insertVoidInvoice(db, ownerA.id, clientA.id, { number: "VOID" });

    for (const status of ["draft", "open", "paid", "void"]) {
      expect(numbersOf(await list({ status }))).toEqual([status.toUpperCase()]);
    }
    expect(numbersOf(await list({ clientId: other.id }))).toEqual(["OPEN"]);
    expect(numbersOf(await list({ projectId: project.id }))).toEqual(["DRAFT"]);
    expect(numbersOf(await list())).toEqual(["DRAFT", "OPEN", "PAID", "VOID"]);
  });

  it("returns overdue invoices only for overdue=true, matching each item's flag", async () => {
    await insertInvoice(db, ownerA.id, clientA.id, { number: "DRAFT", dueOn: PAST });
    await insertOpenInvoice(db, ownerA.id, clientA.id, { number: "LATE", dueOn: PAST });
    await insertOpenInvoice(db, ownerA.id, clientA.id, { number: "TODAY", dueOn: TODAY });
    await insertPaidInvoice(db, ownerA.id, clientA.id, { number: "PAID", dueOn: PAST });
    await insertVoidInvoice(db, ownerA.id, clientA.id, { number: "VOID", dueOn: PAST });

    const all = await list();
    const flagged = all.body.data.filter((item: ListItem) => item.overdue);

    expect(all.body.data).toHaveLength(5);
    expect(flagged.map((item: ListItem) => item.number)).toEqual(["LATE"]);
    expect((await list({ overdue: "true" })).body.data).toEqual(flagged);
    expect((await list({ overdue: "true", status: "open" })).body.data).toEqual(flagged);
  });

  it.each(["draft", "paid", "void"])(
    "returns an empty list for overdue=true with status=%s",
    async (status) => {
      for (const insert of [insertInvoice, insertPaidInvoice, insertVoidInvoice]) {
        await insert(db, ownerA.id, clientA.id, { dueOn: PAST });
      }
      await insertOpenInvoice(db, ownerA.id, clientA.id, { dueOn: PAST });

      const res = await list({ overdue: "true", status });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ data: [], nextCursor: null });
    },
  );

  it.each([
    ["Pacific/Kiritimati", true],
    ["Pacific/Pago_Pago", false],
  ])("judges the same instant by the owner's date in %s: overdue %s", async (timezone, overdue) => {
    const owner = await insertUser(db, { timezone });
    const client = await insertClient(db, owner.id);
    const token = await issueAccessToken(app, owner.id);
    await insertOpenInvoice(db, owner.id, client.id, { dueOn: TODAY });

    const all = await list({}, token);
    const filtered = await list({ overdue: "true" }, token);

    expect(all.body.data.map((item: ListItem) => item.overdue)).toEqual([overdue]);
    expect(filtered.body.data).toHaveLength(overdue ? 1 : 0);
  });

  it("searches the number only, case-insensitively", async () => {
    const named = await insertClient(db, ownerA.id, { companyName: "INV-0042 Ltd" });
    await insertInvoice(db, ownerA.id, clientA.id, { number: "INV-0042" });
    await insertInvoice(db, ownerA.id, named.id, { number: "INV-0043", notes: "INV-0042" });

    expect(numbersOf(await list({ q: " inv-0042 " }))).toEqual(["INV-0042"]);
    expect(numbersOf(await list({ q: "004" }))).toEqual(["INV-0042", "INV-0043"]);
  });

  // §9 row 42
  it("matches %, _ and \\ literally", async () => {
    for (const number of ["50%", "500", "a_b", "axb", String.raw`c\d`]) {
      await insertInvoice(db, ownerA.id, clientA.id, { number });
    }

    expect(numbersOf(await list({ q: "%" }))).toEqual(["50%"]);
    expect(numbersOf(await list({ q: "_" }))).toEqual(["a_b"]);
    expect(numbersOf(await list({ q: "\\" }))).toEqual([String.raw`c\d`]);
  });

  it.each(INVOICE_SORTS.map((sort) => [sort] as [InvoiceSort]))(
    "combines every filter and pages through the result sorted by %s",
    async (sort) => {
      const other = await insertClient(db, ownerA.id);
      const { project } = await insertProject(db, ownerA.id, clientA.id);
      const match = { projectId: project.id, dueOn: PAST };
      const matching: string[] = [];
      for (let i = 0; i < 5; i++) {
        const { invoice } = await insertOpenInvoice(db, ownerA.id, clientA.id, {
          ...match,
          number: `KEEP-${i}`,
        });
        matching.push(invoice.id);
      }
      await insertOpenInvoice(db, ownerA.id, other.id, { ...match, number: "KEEP-client" });
      await insertOpenInvoice(db, ownerA.id, clientA.id, { dueOn: PAST, number: "KEEP-project" });
      await insertOpenInvoice(db, ownerA.id, clientA.id, {
        ...match,
        dueOn: TODAY,
        number: "KEEP-due",
      });
      await insertPaidInvoice(db, ownerA.id, clientA.id, { ...match, number: "KEEP-status" });
      await insertOpenInvoice(db, ownerA.id, clientA.id, { ...match, number: "OTHER" });

      const { ids, pageSizes } = await listAll({
        status: "open",
        clientId: clientA.id,
        projectId: project.id,
        overdue: "true",
        q: "keep",
        sort,
        limit: 2,
      });

      expect(pageSizes).toEqual([2, 2, 1]);
      const order = await expectedOrder(ownerA.id, sort);
      expect(ids).toEqual(order.filter((id) => matching.includes(id)));
    },
  );

  it("never returns another owner's invoices", async () => {
    const clientB = await insertClient(db, ownerB.id);
    const { project } = await insertProject(db, ownerA.id, clientA.id);
    await insertOpenInvoice(db, ownerA.id, clientA.id, { projectId: project.id, dueOn: PAST });
    const { invoice: ofB } = await insertOpenInvoice(db, ownerB.id, clientB.id, { dueOn: PAST });

    for (const query of [{}, { q: "INV" }, { overdue: "true" }]) {
      expect((await listAll({ ...query, limit: 1 }, tokenB)).ids).toEqual([ofB.id]);
    }
    for (const query of [{ clientId: clientA.id }, { projectId: project.id }]) {
      const res = await list(query, tokenB);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ data: [], nextCursor: null });
    }

    const forged = encodeCursor("-createdAt", { id: "ffffffff-ffff-7fff-bfff-ffffffffffff" });
    const forgedRes = await list({ cursor: forged }, tokenB);
    expect(forgedRes.body.data.map((item: ListItem) => item.id)).toEqual([ofB.id]);
  });

  it("answers 400 INVALID_CURSOR for a malformed cursor or one made for the other sort", async () => {
    for (let i = 0; i < 2; i++) await insertInvoice(db, ownerA.id, clientA.id);
    const first = await list({ sort: "createdAt", limit: 1 });

    for (const cursor of ["not-a-cursor!", first.body.nextCursor]) {
      const res = await list({ sort: "-createdAt", cursor });
      expect(res.status).toBe(400);
      expect(res.body.errorCode).toBe("INVALID_CURSOR");
    }
  });

  it.each([
    [{ status: "overdue" }],
    [{ clientId: "not-a-uuid" }],
    [{ projectId: "not-a-uuid" }],
    [{ overdue: "false" }],
    [{ q: "" }],
    [{ q: "x".repeat(101) }],
    [{ sort: "number" }],
    [{ limit: 0 }],
    [{ limit: 101 }],
    [{ unknown: "1" }],
  ])("rejects %j with 422", async (query) => {
    const res = await list(query);
    expect(res.status).toBe(422);
    expect(res.body.errorCode).toBe("VALIDATION_FAILED");
  });

  it("requires authentication", async () => {
    expect((await http().get("/invoices")).status).toBe(401);
  });

  it("documents the list and activity responses in OpenAPI", () => {
    const document = SwaggerModule.createDocument(app, new DocumentBuilder().build());

    for (const path of ["/invoices", "/invoices/{id}/activity"]) {
      expect(document.paths[path]?.get?.responses["200"]).toHaveProperty([
        "content",
        "application/json",
        "schema",
      ]);
    }
  });
});

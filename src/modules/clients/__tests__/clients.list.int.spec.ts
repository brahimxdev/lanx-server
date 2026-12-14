import type { INestApplication } from "@nestjs/common";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { encodeCursor } from "@/core/http/index.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertArchivedClient, insertClient } from "../../../../test/factories/clients.js";
import { insertUser } from "../../../../test/factories/users.js";
import { createAuthTestApp } from "../../../../test/helpers/auth-app.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";
import { toClientResponse } from "../clients.mapper.js";
import { ClientsModule } from "../clients.module.js";
import { CLIENT_SORTS, type ClientSort } from "../clients.schemas.js";
import { clients } from "../clients.tables.js";

type Query = Record<string, string | number>;

interface Listing {
  ids: string[];
  pageSizes: number[];
}

/** Names with repeats and case variants, so the `name` sorts have ties to break (§9 row 25). */
const NAMES = ["Acme Ltd", "acme ltd", "ACME LTD", "Beta Co", "Gamma", "delta", "Delta", "Echo"];

const SORTS = CLIENT_SORTS.map((sort) => [sort] as [ClientSort]);

/** `GET /clients` (TRD §6), §9 rows 15, 17–26. */
describe("List and search clients", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let ownerA: UserRow;
  let ownerB: UserRow;
  let tokenA: string;
  let tokenB: string;

  beforeAll(async () => {
    db = connectTestDatabase();
    redis = connectTestRedis();
    ({ app } = await createAuthTestApp(db, { imports: [ClientsModule] }));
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
    tokenA = await issueAccessToken(app, ownerA.id);
    tokenB = await issueAccessToken(app, ownerB.id);
  });

  const http = () => request(app.getHttpServer());
  const list = (query: Query = {}, as = tokenA) =>
    http().get("/clients").query(query).set(authHeader(as));

  /** Follows `nextCursor` until it is `null`. `between` runs after the first page. */
  const listAll = async (
    query: Query,
    as = tokenA,
    between?: () => Promise<unknown>,
  ): Promise<Listing> => {
    const ids: string[] = [];
    const pageSizes: number[] = [];
    let cursor: string | null | undefined;
    do {
      const res = await list(cursor ? { ...query, cursor } : query, as);
      expect(res.status).toBe(200);
      ids.push(...res.body.data.map((c: { id: string }) => c.id));
      pageSizes.push(res.body.data.length);
      if (pageSizes.length === 1 && between) await between();
      cursor = res.body.nextCursor;
      expect(pageSizes.length).toBeLessThan(200);
    } while (cursor);
    return { ids, pageSizes };
  };

  /**
   * The unpaged order, straight from Postgres. Paging must reproduce it exactly, whatever the
   * database's collation does with case and accents.
   */
  const expectedOrder = async (ownerId: string, sort: ClientSort): Promise<string[]> => {
    const by = sort.startsWith("-") ? desc : asc;
    const order = sort.endsWith("name")
      ? [by(sql`lower(${clients.displayName})`), by(clients.id)]
      : [by(clients.id)];
    const rows = await db
      .select({ id: clients.id })
      .from(clients)
      .where(and(eq(clients.ownerId, ownerId), eq(clients.status, "active")))
      .orderBy(...order);
    return rows.map((r) => r.id);
  };

  const seed = async (ownerId: string, count: number, prefix = "") => {
    const rows = [];
    for (let i = 0; i < count; i++) {
      rows.push(
        await insertClient(db, ownerId, { companyName: `${prefix}${NAMES[i % NAMES.length]}` }),
      );
    }
    return rows;
  };

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  const rawCursor = (payload: unknown) =>
    Buffer.from(JSON.stringify(payload)).toString("base64url");

  describe("paging", () => {
    // §9 rows 23, 25
    it.each(SORTS)("returns 60 clients exactly once, in order, sort=%s", async (sort) => {
      await seed(ownerA.id, 60);
      const expected = await expectedOrder(ownerA.id, sort);

      const { ids, pageSizes } = await listAll({ sort, limit: 25 });

      expect(pageSizes).toEqual([25, 25, 10]);
      expect(ids).toEqual(expected);
      expect(new Set(ids).size).toBe(60);
    });

    it("ends with nextCursor: null and returns the client shape", async () => {
      const [client] = await seed(ownerA.id, 1);

      const res = await list();

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ data: [toClientResponse(client!)], nextCursor: null });
    });

    it("defaults to limit 25 and sort=name", async () => {
      await seed(ownerA.id, 30);

      const res = await list();

      expect(res.body.data).toHaveLength(25);
      expect(res.body.data.map((c: { id: string }) => c.id)).toEqual(
        (await expectedOrder(ownerA.id, "name")).slice(0, 25),
      );
      expect(res.body.nextCursor).toEqual(expect.any(String));
    });

    // §9 row 23
    it.each(SORTS)(
      "has no duplicate or gap among the original 60 when clients are added between pages, sort=%s",
      async (sort) => {
        await seed(ownerA.id, 60);
        const expected = await expectedOrder(ownerA.id, sort);
        const added: string[] = [];

        const { ids } = await listAll({ sort, limit: 25 }, tokenA, async () => {
          for (const name of ["0 First", "Mid", "zzz Last"]) {
            added.push((await insertClient(db, ownerA.id, { companyName: name })).id);
          }
        });

        expect(ids.filter((id) => !added.includes(id))).toEqual(expected);
        expect(new Set(ids).size).toBe(ids.length);
      },
    );

    // §9 row 25
    it("keeps clients with the same name in a stable order across pages", async () => {
      for (let i = 0; i < 7; i++) await insertClient(db, ownerA.id, { companyName: "Same Name" });
      const expected = await expectedOrder(ownerA.id, "name");

      for (const limit of [1, 2, 3]) {
        expect((await listAll({ sort: "name", limit })).ids).toEqual(expected);
        expect((await listAll({ sort: "-name", limit })).ids).toEqual([...expected].reverse());
      }
    });

    it("sorts companies and people together by displayName", async () => {
      await insertClient(db, ownerA.id, { companyName: "Zenith Ltd" });
      await insertClient(db, ownerA.id, { companyName: null, firstName: "Bola", lastName: "Ade" });
      await insertClient(db, ownerA.id, { companyName: null, firstName: "Ada", lastName: null });
      await insertClient(db, ownerA.id, { companyName: "Mango Co", firstName: "Aaron" });

      const res = await list({ sort: "name" });

      expect(res.body.data.map((c: { displayName: string }) => c.displayName)).toEqual([
        "Ada",
        "Bola Ade",
        "Mango Co",
        "Zenith Ltd",
      ]);
    });

    it.each([["name"], ["-name"]] as [ClientSort][])(
      "pages unicode names consistently with the cursor, sort=%s",
      async (sort) => {
        for (const name of ["Ömer", "omer", "ÉCOLE", "école", "Ecole", "Ålborg", "zed", "Zed"]) {
          await insertClient(db, ownerA.id, { companyName: name });
        }

        const { ids, pageSizes } = await listAll({ sort, limit: 1 });

        expect(ids).toEqual(await expectedOrder(ownerA.id, sort));
        expect(pageSizes.every((n) => n === 1)).toBe(true);
      },
    );
  });

  // §9 row 15 shape: the filter is applied on every page
  describe("status filter", () => {
    const seedMixed = async () => {
      const active = await insertClient(db, ownerA.id, { companyName: "Active Co" });
      const archived = await insertArchivedClient(db, ownerA.id, { companyName: "Archived Co" });
      return { active, archived };
    };
    const names = (res: request.Response) =>
      res.body.data.map((c: { displayName: string }) => c.displayName);

    it("defaults to active", async () => {
      await seedMixed();
      expect(names(await list())).toEqual(["Active Co"]);
    });

    it("lists archived only with status=archived", async () => {
      await seedMixed();
      const res = await list({ status: "archived" });
      expect(names(res)).toEqual(["Archived Co"]);
      expect(res.body.data[0].status).toBe("archived");
    });

    it("lists both with status=all", async () => {
      await seedMixed();
      expect(names(await list({ status: "all" }))).toEqual(["Active Co", "Archived Co"]);
    });
  });

  // §9 rows 22, 26
  describe("search", () => {
    const contact = { firstName: "Pat", lastName: "Doe", email: "pat@example.test" };
    const names = (res: request.Response) =>
      res.body.data.map((c: { displayName: string }) => c.displayName).sort();

    it.each([
      ["companyName", "WIND", "Northwind Traders"],
      ["firstName", "augus", "Augusta Co"],
      ["lastName", "hopper", "Grace Co"],
      ["the full name", "lin mo", "Lin Mo"],
      ["email", "CONTOSO", "Contoso Billing"],
    ])("matches %s case-insensitively, anywhere in the text", async (_col, q, expected) => {
      await insertClient(db, ownerA.id, { ...contact, companyName: "Northwind Traders" });
      await insertClient(db, ownerA.id, {
        ...contact,
        companyName: "Augusta Co",
        firstName: "AUGUSTA",
      });
      await insertClient(db, ownerA.id, {
        ...contact,
        companyName: "Grace Co",
        lastName: "HOPPER",
      });
      await insertClient(db, ownerA.id, {
        ...contact,
        companyName: null,
        firstName: "Lin",
        lastName: "Mo",
      });
      await insertClient(db, ownerA.id, {
        ...contact,
        companyName: "Contoso Billing",
        email: "billing@contoso.example",
      });
      await insertClient(db, ownerA.id, { ...contact, companyName: "Unrelated" });

      expect(names(await list({ q }))).toEqual([expected]);
    });

    it.each([
      ["%", "50%", "Save 50% now", "Save 500 now"],
      ["_", "a_b", "Studio a_b", "Studio axb"],
      ["\\", "a\\b", "Path a\\b", "Path ab"],
    ])("matches %s literally", async (_char, q, literal, decoy) => {
      await insertClient(db, ownerA.id, { ...contact, companyName: literal });
      await insertClient(db, ownerA.id, { ...contact, companyName: decoy });

      expect(names(await list({ q }))).toEqual([literal]);
    });

    it("trims q", async () => {
      await insertClient(db, ownerA.id, { ...contact, companyName: "Northwind" });
      expect(names(await list({ q: "  north  " }))).toEqual(["Northwind"]);
    });

    it("pages search results like an unfiltered list (§9 row 26)", async () => {
      const matching = await seed(ownerA.id, 30, "Match ");
      await seed(ownerA.id, 10, "Other ");
      const expected = (await expectedOrder(ownerA.id, "name")).filter((id) =>
        matching.some((m) => m.id === id),
      );

      const { ids, pageSizes } = await listAll({ q: "match", sort: "name", limit: 7 });

      expect(ids).toEqual(expected);
      expect(pageSizes).toEqual([7, 7, 7, 7, 2]);
    });
  });

  describe("errors", () => {
    const ID = "0193b1e2-7c4a-7d10-9b1e-3f0c2a1d4e5f";

    // §9 row 19
    it("answers 400 INVALID_CURSOR for a cursor made for another sort", async () => {
      await seed(ownerA.id, 3);
      const first = await list({ sort: "name", limit: 1 });

      const res = await list({ sort: "-createdAt", cursor: first.body.nextCursor });

      expectProblem(res, "INVALID_CURSOR", 400);
    });

    // §9 row 18
    it.each([
      ["garbage", "not a cursor!"],
      ["not JSON", Buffer.from("hello").toString("base64url")],
      ["truncated", rawCursor({ v: 1, s: "name", k: "acme", id: ID }).slice(0, 20)],
      ["an old version", rawCursor({ v: 2, s: "name", k: "acme", id: ID })],
      ["a non-uuid id", rawCursor({ v: 1, s: "name", k: "acme", id: "42" })],
      ["a numeric k on a name sort", rawCursor({ v: 1, s: "name", k: 7, id: ID })],
      ["a k on a createdAt sort", rawCursor({ v: 1, s: "createdAt", k: "x", id: ID })],
    ])("answers 400 INVALID_CURSOR for %s", async (label, cursor) => {
      const sort = label.includes("createdAt") ? "createdAt" : "name";
      expectProblem(await list({ sort, cursor }), "INVALID_CURSOR", 400);
    });

    // §9 row 21
    it.each([
      ["limit=0", { limit: 0 }],
      ["limit=101", { limit: 101 }],
      ["limit=abc", { limit: "abc" }],
      ["limit=2.5", { limit: 2.5 }],
      ["sort=email", { sort: "email" }],
      ["status=deleted", { status: "deleted" }],
      ["q= (empty)", { q: "" }],
      ["q of spaces", { q: "   " }],
      ["q over 100 characters", { q: "a".repeat(101) }],
      ["a 513-character cursor", { cursor: "a".repeat(513) }],
      ["an unknown parameter", { stauts: "active" }],
    ])("answers 422 VALIDATION_FAILED for %s", async (_label, query) => {
      const res = await list(query);
      expectProblem(res, "VALIDATION_FAILED", 422);
      expect(res.body.errors).toEqual(expect.arrayContaining([expect.anything()]));
    });

    it("answers 401 without a token", async () => {
      expectProblem(await http().get("/clients"), "UNAUTHORIZED", 401);
    });
  });

  // §9 rows 17, 20
  describe("ownership isolation", () => {
    it("never shows B any of A's clients, with or without q", async () => {
      await seed(ownerA.id, 10, "Alpha ");
      const bClients = await seed(ownerB.id, 3, "Bravo ");
      const bIds = bClients.map((c) => c.id).sort();

      const all = await listAll({ status: "all", limit: 2 }, tokenB);
      const searchA = await list({ q: "alpha", status: "all" }, tokenB);
      const searchShared = await list({ q: "acme" }, tokenB);

      expect([...all.ids].sort()).toEqual(bIds);
      expect(searchA.body).toEqual({ data: [], nextCursor: null });
      expect(searchShared.body.data.map((c: { id: string }) => c.id).sort()).toEqual(bIds);
    });

    it("keeps a forged cursor carrying A's id inside B's rows", async () => {
      const aClients = await seed(ownerA.id, 5, "Alpha ");
      await seed(ownerB.id, 3, "Bravo ");
      const bExpected = await expectedOrder(ownerB.id, "name");

      for (const target of aClients) {
        const forged = encodeCursor("name", { key: "", id: target.id });
        const res = await list({ sort: "name", cursor: forged }, tokenB);
        expect(res.status).toBe(200);
        expect(res.body.data.map((c: { id: string }) => c.id)).toEqual(bExpected);
      }

      const forgedById = encodeCursor("createdAt", { id: aClients[0]!.id });
      const byId = await list({ sort: "createdAt", cursor: forgedById }, tokenB);
      expect(byId.status).toBe(200);
      for (const c of byId.body.data) expect(bExpected).toContain(c.id);
    });

    it("keeps A's real cursor inside B's rows", async () => {
      await seed(ownerA.id, 5, "Alpha ");
      await seed(ownerB.id, 3, "Zulu ");
      const aPage = await list({ sort: "name", limit: 2 });

      const res = await list({ sort: "name", cursor: aPage.body.nextCursor }, tokenB);

      expect(res.status).toBe(200);
      expect(res.body.data.map((c: { id: string }) => c.id)).toEqual(
        await expectedOrder(ownerB.id, "name"),
      );
    });
  });
});

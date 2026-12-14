import type { INestApplication } from "@nestjs/common";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertArchivedClient, insertClient } from "../../../../test/factories/clients.js";
import { insertUser } from "../../../../test/factories/users.js";
import { createAuthTestApp } from "../../../../test/helpers/auth-app.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import { expectOwnerIsolation, type OwnedRoute } from "../../../../test/helpers/ownership.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";
import { ClientsModule } from "../clients.module.js";
import type { ListClientsResponse } from "../clients.schemas.js";
import { type ClientRow, clients } from "../clients.tables.js";

/** Every `:id` route in TRD §6, with a body that passes validation. */
const CLIENT_ROUTES: readonly OwnedRoute[] = [
  { method: "get", path: (id) => `/clients/${id}` },
  {
    method: "patch",
    path: (id) => `/clients/${id}`,
    body: { companyName: "Hijacked", notes: null },
  },
  { method: "post", path: (id) => `/clients/${id}/archive` },
  { method: "post", path: (id) => `/clients/${id}/restore` },
];

/** Ownership isolation for every client route (TRD §12), §9 rows 16–17. */
describe("Client ownership isolation", () => {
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

  const reload = async (client: ClientRow): Promise<ClientRow> => {
    const [row] = await db.select().from(clients).where(eq(clients.id, client.id));
    if (!row) throw new Error(`Client ${client.id} disappeared`);
    return row;
  };

  // §9 row 16
  describe("`:id` routes", () => {
    it.each([
      ["active", insertClient],
      ["archived", insertArchivedClient],
    ] as const)(
      "answers 404 NOT_FOUND to B on every route for A's %s client, and leaves it unchanged",
      async (_status, insert) => {
        const client = await insert(db, ownerA.id);

        await expectOwnerIsolation(app, tokenB, client.id, CLIENT_ROUTES);

        expect(await reload(client)).toEqual(client);
      },
    );

    it("fails when a route answers anything but 404 (the owner's own token gets 200)", async () => {
      const client = await insertClient(db, ownerA.id);

      await expect(expectOwnerIsolation(app, tokenA, client.id, CLIENT_ROUTES)).rejects.toThrow(
        /GET \/clients\/.+ status/,
      );
    });
  });

  // §9 row 17
  describe("list and search", () => {
    const listAs = async (token: string, query: Record<string, string> = {}) => {
      const res = await request(app.getHttpServer())
        .get("/clients")
        .query(query)
        .set(authHeader(token));
      expect(res.status).toBe(200);
      return res.body as ListClientsResponse;
    };

    it.each([
      ["without q", {}],
      ["with all statuses", { status: "all" }],
      ["with q = A's client name", { q: "Ownership Probe", status: "all" }],
      ["with q = A's client email", { q: "probe@a.example", status: "all" }],
    ] as const)("returns none of A's clients to B %s", async (_case, query) => {
      const shared = { companyName: "Ownership Probe", email: "probe@a.example" };
      const aClients = [
        await insertClient(db, ownerA.id, shared),
        await insertArchivedClient(db, ownerA.id, shared),
      ];
      const bClient = await insertClient(db, ownerB.id, {
        companyName: "B's Own",
        email: "b@b.example",
      });

      const asB = await listAs(tokenB, query);
      const asA = await listAs(tokenA, query);

      const aIds = aClients.map((c) => c.id);
      expect(asB.data.some((c) => aIds.includes(c.id))).toBe(false);
      expect(asB.nextCursor).toBeNull();
      if (!("q" in query)) expect(asB.data.map((c) => c.id)).toEqual([bClient.id]);
      // A, the owner, does see them: the filter is the owner, not the query.
      expect(asA.data.some((c) => aIds.includes(c.id))).toBe(true);
    });
  });
});

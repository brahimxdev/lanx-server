import { randomUUID } from "node:crypto";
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
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";
import { toClientResponse } from "../clients.mapper.js";
import { ClientsModule } from "../clients.module.js";
import { type ClientRow, clients } from "../clients.tables.js";

/** `PATCH /clients/:id` (TRD §6), §9 rows 1, 5 and 16. */
describe("Update clients", () => {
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
  const patchClient = (id: string, body: object, as = tokenA) =>
    http().patch(`/clients/${id}`).set(authHeader(as)).send(body);

  const reload = async (client: ClientRow): Promise<ClientRow> => {
    const [row] = await db.select().from(clients).where(eq(clients.id, client.id));
    if (!row) throw new Error(`Client ${client.id} disappeared`);
    return row;
  };

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  describe("PATCH semantics", () => {
    it("answers 409 ALREADY_EXISTS for an email another active client of the owner has", async () => {
      const other = await insertClient(db, ownerA.id, { email: "taken@acme.example" });
      const client = await insertClient(db, ownerA.id);

      expectProblem(
        await patchClient(client.id, { email: "TAKEN@acme.example" }),
        "ALREADY_EXISTS",
        409,
      );
      expect((await reload(client)).email).toBe(client.email);
      expect(other.email).toBe("taken@acme.example");
    });

    it("changes only the fields sent: missing stays, null clears, empty string → null", async () => {
      const client = await insertClient(db, ownerA.id);

      const res = await patchClient(client.id, {
        companyName: "Acme Holdings",
        phone: null,
        city: "",
        notes: "  Pays on the 15th.  ",
      });

      expect(res.status).toBe(200);
      const after = await reload(client);
      expect(after).toMatchObject({
        companyName: "Acme Holdings",
        phone: null,
        city: null,
        notes: "Pays on the 15th.",
        // untouched
        firstName: client.firstName,
        lastName: client.lastName,
        email: client.email,
        addressLine1: client.addressLine1,
        region: client.region,
        postalCode: client.postalCode,
        country: client.country,
        taxId: client.taxId,
        status: "active",
        archivedAt: null,
        createdAt: client.createdAt,
      });
      expect(res.body).toEqual(toClientResponse(after));
    });

    it("clears the company name of a client with a person, who becomes its displayName", async () => {
      const client = await insertClient(db, ownerA.id);

      const res = await patchClient(client.id, { companyName: null });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        companyName: null,
        firstName: "Ada",
        displayName: "Ada Obi",
      });
    });

    it.each([
      ["both names", { companyName: null, firstName: "" }, {}],
      ["the company of a company-only client", { companyName: "" }, { firstName: null }],
      ["the first name of a person-only client", { firstName: null }, { companyName: null }],
    ])(
      "refuses to clear %s: 422 VALIDATION_FAILED, nothing changed",
      async (_label, body, seed) => {
        const client = await insertClient(db, ownerA.id, seed);

        const res = await patchClient(client.id, body);

        expectProblem(res, "VALIDATION_FAILED", 422);
        expect(res.body.errors).toEqual([
          { path: "companyName", message: "Set companyName or firstName" },
        ]);
        expect(await reload(client)).toEqual(client);
      },
    );

    it("sets a field that was null", async () => {
      const client = await insertClient(db, ownerA.id, { addressLine2: null });

      const res = await patchClient(client.id, { addressLine2: "Floor 3" });

      expect(res.status).toBe(200);
      expect(res.body.addressLine2).toBe("Floor 3");
      expect((await reload(client)).addressLine2).toBe("Floor 3");
    });

    it("refuses an empty body: 422 VALIDATION_FAILED (Nothing to update)", async () => {
      const client = await insertClient(db, ownerA.id);

      const res = await patchClient(client.id, {});

      expectProblem(res, "VALIDATION_FAILED", 422);
      expect(JSON.stringify(res.body.errors)).toContain("Nothing to update");
      expect(await reload(client)).toEqual(client);
    });

    // §9 row 1
    it.each([
      ["the old name field", { name: "Acme" }],
      ["the old contactName field", { contactName: "Ada" }],
      ["a lowercase country", { country: "gb" }],
      ["a country that is not an ISO code", { country: "UK" }],
      ["a bad email", { email: "nope" }],
      ["a null email", { email: null }],
      ["an empty email", { email: "" }],
      ["a 201-character company name", { companyName: "a".repeat(201) }],
      ["a 101-character first name", { firstName: "a".repeat(101) }],
      ["an unknown field", { website: "https://acme.example" }],
      ["a status", { status: "archived" }],
      ["archivedAt", { archivedAt: null }],
    ])("refuses %s: 422 VALIDATION_FAILED with errors[]", async (_label, body) => {
      const client = await insertClient(db, ownerA.id);

      const res = await patchClient(client.id, body);

      expectProblem(res, "VALIDATION_FAILED", 422);
      expect(res.body.errors).toEqual(expect.arrayContaining([expect.anything()]));
      expect(await reload(client)).toEqual(client);
    });
  });

  // §9 row 5: PATCH is not a transition and never writes status or archived_at
  describe("on an archived client", () => {
    it("updates the details and leaves status and archivedAt unchanged", async () => {
      const archivedAt = new Date("2026-12-01T08:00:00.000Z");
      const client = await insertArchivedClient(db, ownerA.id, { archivedAt });

      const res = await patchClient(client.id, { email: "billing@acme.example" });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        email: "billing@acme.example",
        status: "archived",
        archivedAt: archivedAt.toISOString(),
      });
      expect(await reload(client)).toMatchObject({
        email: "billing@acme.example",
        status: "archived",
        archivedAt,
      });
    });
  });

  describe("errors", () => {
    it("answers 404 NOT_FOUND for an unknown id", async () => {
      const res = await patchClient(randomUUID(), { companyName: "Acme" });

      expectProblem(res, "NOT_FOUND", 404);
      expect(res.body.detail).toBe("Client not found.");
    });

    it("answers 422 VALIDATION_FAILED for a malformed id", async () => {
      expectProblem(
        await patchClient("not-a-uuid", { companyName: "Acme" }),
        "VALIDATION_FAILED",
        422,
      );
    });

    it("answers 401 without a token", async () => {
      const client = await insertClient(db, ownerA.id);

      expectProblem(
        await http().patch(`/clients/${client.id}`).send({ companyName: "Acme" }),
        "UNAUTHORIZED",
        401,
      );
    });
  });

  // §9 row 16
  describe("ownership isolation", () => {
    it("answers 404 to B's GET and PATCH on A's client, and A's row is unchanged", async () => {
      const client = await insertClient(db, ownerA.id);

      const read = await http().get(`/clients/${client.id}`).set(authHeader(tokenB));
      const write = await patchClient(
        client.id,
        { companyName: "Taken over", notes: null },
        tokenB,
      );

      expectProblem(read, "NOT_FOUND", 404);
      expectProblem(write, "NOT_FOUND", 404);
      expect(write.body.detail).toBe("Client not found.");
      expect(await reload(client)).toEqual(client);
    });
  });
});

import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { IdempotencyCoreModule } from "@/core/idempotency/index.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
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
import { ClientsModule } from "../clients.module.js";
import { clients } from "../clients.tables.js";

const EMPTY_FIELDS = {
  phone: null,
  addressLine1: null,
  addressLine2: null,
  city: null,
  region: null,
  postalCode: null,
  country: null,
  taxId: null,
  notes: null,
};

const FULL_BODY = {
  companyName: "Acme Ltd",
  firstName: "Ada",
  lastName: "Obi",
  email: "ada@acme.example",
  phone: "+234 801 234 5678",
  addressLine1: "12 Marina Road",
  addressLine2: "Floor 3",
  city: "Lagos",
  region: "Lagos",
  postalCode: "101001",
  country: "NG",
  taxId: "12345678-0001",
  notes: "Prefers invoices on the 1st.",
};

// TRD §9 rows 1, 6, 7, 16
describe("Create and get clients", () => {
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
    ({ app } = await createAuthTestApp(db, {
      imports: [ClientsModule, IdempotencyCoreModule.forRoot("api")],
    }));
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
  const createClient = (body: object, { as = tokenA, key }: { as?: string; key?: string } = {}) => {
    const req = http().post("/clients").set(authHeader(as));
    if (key !== undefined) req.set("Idempotency-Key", key);
    return req.send(body);
  };
  const getClient = (id: string, as = tokenA) => http().get(`/clients/${id}`).set(authHeader(as));

  const clientRowsOf = (ownerId: string) =>
    db.select().from(clients).where(eq(clients.ownerId, ownerId));

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  describe("POST /clients", () => {
    it("creates an active client from a company name alone, every optional field null", async () => {
      const res = await createClient({ companyName: "Acme", email: "acme@example.test" });

      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        id: expect.any(String),
        status: "active",
        companyName: "Acme",
        firstName: null,
        lastName: null,
        displayName: "Acme",
        email: "acme@example.test",
        ...EMPTY_FIELDS,
        archivedAt: null,
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
      });
      const rows = await clientRowsOf(ownerA.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: res.body.id, ownerId: ownerA.id, status: "active" });
    });

    it.each([
      ["a first name alone", { firstName: "Ada" }, "Ada"],
      ["a person", { firstName: "Ada", lastName: "Obi" }, "Ada Obi"],
      [
        "a company and a person",
        { companyName: "Acme", firstName: "Ada", lastName: "Obi" },
        "Acme",
      ],
    ])("creates a client from %s, displayed as %j", async (_label, body, displayName) => {
      const res = await createClient({ ...body, email: "ada@example.test" });

      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ companyName: null, lastName: null, ...body, displayName });
    });

    it("round-trips a full body through GET /clients/:id", async () => {
      const created = await createClient(FULL_BODY);

      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({
        ...FULL_BODY,
        displayName: "Acme Ltd",
        status: "active",
        archivedAt: null,
      });

      const fetched = await getClient(created.body.id);
      expect(fetched.status).toBe(200);
      expect(fetched.body).toEqual(created.body);
    });

    it("trims text and stores empty strings as null", async () => {
      const created = await createClient({
        companyName: "  Acme  ",
        email: "acme@example.test",
        firstName: "",
        lastName: "   ",
        phone: "   ",
        city: "",
        notes: "",
      });

      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({
        companyName: "Acme",
        firstName: null,
        lastName: null,
        phone: null,
        city: null,
        notes: null,
      });
      expect((await getClient(created.body.id)).body).toEqual(created.body);
    });

    it("answers 401 without a token", async () => {
      expectProblem(
        await http().post("/clients").send({ companyName: "Acme" }),
        "UNAUTHORIZED",
        401,
      );
    });

    // §9 row 1
    it.each([
      ["a lowercase country", { companyName: "Acme", country: "ng", email: "a@example.test" }],
      [
        "a country that is not an ISO code",
        { companyName: "Acme", country: "ZZ", email: "a@example.test" },
      ],
      ["a bad email", { companyName: "Acme", email: "not-an-email" }],
      ["a 201-character company name", { companyName: "a".repeat(201), email: "a@example.test" }],
      ["a 101-character first name", { firstName: "a".repeat(101), email: "a@example.test" }],
      [
        "a 101-character last name",
        { firstName: "Ada", lastName: "a".repeat(101), email: "a@example.test" },
      ],
      ["neither company nor first name", { lastName: "Obi", email: "obi@example.test" }],
      [
        "a blank company and first name",
        { companyName: "   ", firstName: "", email: "a@example.test" },
      ],
      ["no email", { companyName: "Acme" }],
      ["a null email", { companyName: "Acme", email: null }],
      ["an empty body", {}],
      ["the old name field", { name: "Acme", email: "a@example.test" }],
      [
        "the old contactName field",
        { companyName: "Acme", contactName: "Ada", email: "a@example.test" },
      ],
      [
        "an unknown field",
        { companyName: "Acme", website: "https://acme.example", email: "a@example.test" },
      ],
      ["a status", { companyName: "Acme", status: "archived", email: "a@example.test" }],
      [
        "an overlong note",
        { companyName: "Acme", notes: "n".repeat(5001), email: "a@example.test" },
      ],
    ])("refuses %s: 422 VALIDATION_FAILED with errors[]", async (_label, body) => {
      const res = await createClient(body);

      expectProblem(res, "VALIDATION_FAILED", 422);
      expect(res.body.errors).toEqual(expect.arrayContaining([expect.anything()]));
      expect(await clientRowsOf(ownerA.id)).toHaveLength(0);
    });

    describe("with an Idempotency-Key", () => {
      // §9 row 6
      it("replays the first 201 for the same key and body, creating one client", async () => {
        const first = await createClient(FULL_BODY, { key: "client-1" });
        const second = await createClient(FULL_BODY, { key: "client-1" });

        expect(first.status).toBe(201);
        expect(first.headers["idempotent-replayed"]).toBeUndefined();
        expect(second.status).toBe(201);
        expect(second.headers["idempotent-replayed"]).toBe("true");
        expect(second.body).toEqual(first.body);
        expect(await clientRowsOf(ownerA.id)).toHaveLength(1);
      });

      it("refuses the same key with a different body: 422 IDEMPOTENCY_KEY_REUSED", async () => {
        expect((await createClient(FULL_BODY, { key: "client-1" })).status).toBe(201);

        const reused = await createClient(
          { ...FULL_BODY, companyName: "Other" },
          { key: "client-1" },
        );

        expectProblem(reused, "IDEMPOTENCY_KEY_REUSED", 422);
        expect(await clientRowsOf(ownerA.id)).toHaveLength(1);
      });

      it("scopes the key to the owner: B's identical key creates B's own client", async () => {
        const forA = await createClient(FULL_BODY, { key: "shared" });
        const forB = await createClient(FULL_BODY, { key: "shared", as: tokenB });

        expect([forA.status, forB.status]).toEqual([201, 201]);
        expect(forB.headers["idempotent-replayed"]).toBeUndefined();
        expect(forB.body.id).not.toBe(forA.body.id);
        expect(await clientRowsOf(ownerB.id)).toHaveLength(1);
      });
    });

    // §9 row 7
    it("creates two clients for two requests without a key", async () => {
      const first = await createClient(FULL_BODY);
      const second = await createClient({ ...FULL_BODY, email: "billing@acme.example" });

      expect([first.status, second.status]).toEqual([201, 201]);
      expect(second.body.id).not.toBe(first.body.id);
      expect(await clientRowsOf(ownerA.id)).toHaveLength(2);
    });

    it("answers 409 ALREADY_EXISTS for an email another active client of the owner has", async () => {
      expect((await createClient(FULL_BODY)).status).toBe(201);

      const res = await createClient({ ...FULL_BODY, email: "ADA@acme.example" });

      expectProblem(res, "ALREADY_EXISTS", 409);
      expect(await clientRowsOf(ownerA.id)).toHaveLength(1);
    });

    it("lets another owner use the same email", async () => {
      expect((await createClient(FULL_BODY)).status).toBe(201);
      expect((await createClient(FULL_BODY, { as: tokenB })).status).toBe(201);
    });
  });

  describe("GET /clients/:id", () => {
    it("returns an archived client too", async () => {
      const archived = await insertClient(db, ownerA.id, {
        status: "archived",
        archivedAt: new Date("2026-12-01T00:00:00.000Z"),
      });

      const res = await getClient(archived.id);

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        id: archived.id,
        status: "archived",
        archivedAt: "2026-12-01T00:00:00.000Z",
      });
    });

    it("answers 404 NOT_FOUND for an unknown id", async () => {
      const res = await getClient(randomUUID());

      expectProblem(res, "NOT_FOUND", 404);
      expect(res.body.detail).toBe("Client not found.");
    });

    // §9 row 16
    it("answers 404 NOT_FOUND for another owner's client, as for an unknown id", async () => {
      const client = await insertClient(db, ownerA.id);

      const res = await getClient(client.id, tokenB);

      expectProblem(res, "NOT_FOUND", 404);
      expect(res.body.detail).toBe("Client not found.");
    });

    it("answers 422 VALIDATION_FAILED for a malformed id", async () => {
      expectProblem(await getClient("not-a-uuid"), "VALIDATION_FAILED", 422);
    });
  });

  describe("OpenAPI", () => {
    it("documents the three routes with request and response schemas", () => {
      // As `/docs-json` serves it: plain JSON, read without the OpenAPI types.
      // oxlint-disable-next-line typescript/no-explicit-any
      const document: any = JSON.parse(
        JSON.stringify(SwaggerModule.createDocument(app, new DocumentBuilder().build())),
      );
      const schemaOf = (content: { "application/json": { schema: object } }) =>
        content["application/json"].schema;

      const create = document.paths["/clients"].post;
      const get = document.paths["/clients/{id}"].get;
      const patch = document.paths["/clients/{id}"].patch;

      const createBody = schemaOf(create.requestBody.content);
      expect(createBody).toHaveProperty("required", ["email"]);
      expect(createBody).toHaveProperty("properties.companyName");
      expect(createBody).toHaveProperty("properties.firstName");
      expect(createBody).toHaveProperty("properties.country");
      expect(schemaOf(create.responses["201"].content)).toHaveProperty("properties.notes");

      expect(schemaOf(get.responses["200"].content)).toHaveProperty("properties.status");

      expect(schemaOf(patch.requestBody.content)).toHaveProperty("properties.lastName");
      expect(schemaOf(patch.responses["200"].content)).toHaveProperty("properties.archivedAt");

      for (const operation of [create, get, patch]) {
        expect(operation.security).toEqual([{ "access-token": [] }]);
      }
    });
  });
});

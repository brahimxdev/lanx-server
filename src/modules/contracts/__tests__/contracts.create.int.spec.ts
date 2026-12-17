import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { and, eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { activityEvents } from "@/core/activity/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertArchivedClient, insertClient } from "../../../../test/factories/clients.js";
import { insertSentContract } from "../../../../test/factories/contracts.js";
import { insertUser } from "../../../../test/factories/users.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import { createContractsTestApp } from "../../../../test/helpers/contracts-app.js";
import { expectOwnerIsolation } from "../../../../test/helpers/ownership.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";
import { contracts } from "../contracts.tables.js";

const EXAMPLE_SCHEDULE = {
  billingType: "milestone",
  totalAmount: 190000,
  milestones: [
    { title: "Deposit", amount: 50000, dueOn: "2027-01-05", invoiceTrigger: "on_due_date" },
    { title: "Delivery", amount: 140000 },
  ],
};

// TRD §9 rows 1, 2, 7, 35
describe("Create and get contracts", () => {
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
    ({ app } = await createContractsTestApp(db));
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
  const minimal = () => ({ clientId: clientA.id, title: "Website maintenance", currency: "USD" });
  const createContract = (
    body: object,
    { as = tokenA, key }: { as?: string; key?: string } = {},
  ) => {
    const req = http().post("/contracts").set(authHeader(as));
    if (key !== undefined) req.set("Idempotency-Key", key);
    return req.send(body);
  };
  const getContract = (id: string, as = tokenA) =>
    http().get(`/contracts/${id}`).set(authHeader(as));

  const contractRowsOf = (ownerId: string) =>
    db.select().from(contracts).where(eq(contracts.ownerId, ownerId));

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  describe("POST /contracts", () => {
    it("creates a draft from the minimal body with the default schedule and its problems", async () => {
      const res = await createContract(minimal());

      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        id: expect.any(String),
        number: "CON-0001",
        status: "draft",
        revision: 0,
        proposalId: null,
        clientId: clientA.id,
        title: "Website maintenance",
        scope: null,
        terms: null,
        currency: "USD",
        taxRateBps: 0,
        schedule: { billingType: "fixed", totalAmount: 0, milestones: [] },
        scheduleTotal: 0,
        problems: ["no_scope", "zero_total", "no_milestones", "fixed_needs_one_milestone"],
        contentHash: null,
        publicUrl: null,
        signatures: [],
        sentAt: null,
        viewedAt: null,
        signedAt: null,
        voidedAt: null,
        voidReason: null,
        signedPdfFileId: null,
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
      });
    });

    it("stores a full contract with schedule positions in array order", async () => {
      const res = await createContract({
        ...minimal(),
        scope: "Monthly updates",
        terms: "Net 14",
        taxRateBps: 750,
        schedule: EXAMPLE_SCHEDULE,
      });

      expect(res.status).toBe(201);
      expect(res.body.schedule).toEqual({
        billingType: "milestone",
        totalAmount: 190000,
        milestones: [
          {
            position: 0,
            title: "Deposit",
            description: null,
            amount: 50000,
            dueOn: "2027-01-05",
            invoiceTrigger: "on_due_date",
          },
          {
            position: 1,
            title: "Delivery",
            description: null,
            amount: 140000,
            dueOn: null,
            invoiceTrigger: "on_completion",
          },
        ],
      });
      expect(res.body).toMatchObject({ scheduleTotal: 190000, problems: [], taxRateBps: 750 });
    });

    it("stores empty scope and terms as null", async () => {
      const res = await createContract({ ...minimal(), scope: "", terms: "" });

      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ scope: null, terms: null });
    });

    it("records contract.created by the owner", async () => {
      const res = await createContract(minimal());

      const events = await db
        .select()
        .from(activityEvents)
        .where(
          and(eq(activityEvents.subjectType, "contract"), eq(activityEvents.subjectId, res.body.id)),
        );
      expect(events).toEqual([
        expect.objectContaining({
          ownerId: ownerA.id,
          action: "contract.created",
          actor: "owner",
          data: { revision: 0 },
        }),
      ]);
    });

    it("replays the first 201 for the same Idempotency-Key, creating one contract", async () => {
      const first = await createContract(minimal(), { key: "contract-1" });
      const second = await createContract(minimal(), { key: "contract-1" });

      expect([first.status, second.status]).toEqual([201, 201]);
      expect(first.headers["idempotent-replayed"]).toBeUndefined();
      expect(second.headers["idempotent-replayed"]).toBe("true");
      expect(second.body).toEqual(first.body);
      expect(await contractRowsOf(ownerA.id)).toHaveLength(1);
    });

    // §9 row 7
    it("gives 10 concurrent creates 10 distinct numbers", async () => {
      const responses = await Promise.all(
        Array.from({ length: 10 }, () => createContract(minimal())),
      );

      expect(responses.map((res) => res.status)).toEqual(Array(10).fill(201));
      expect(new Set(responses.map((res) => res.body.number))).toEqual(
        new Set(Array.from({ length: 10 }, (_, i) => `CON-${String(i + 1).padStart(4, "0")}`)),
      );
    });

    it("refuses an archived client: 409 CLIENT_ARCHIVED", async () => {
      const archived = await insertArchivedClient(db, ownerA.id);

      const res = await createContract({ ...minimal(), clientId: archived.id });

      expectProblem(res, "CLIENT_ARCHIVED", 409);
      expect(await contractRowsOf(ownerA.id)).toHaveLength(0);
    });

    // §9 row 35
    it.each([
      ["another owner's client", async () => (await insertClient(db, ownerB.id)).id],
      ["an unknown client", async () => randomUUID()],
    ])("refuses %s: 404 NOT_FOUND", async (_label, clientIdOf) => {
      const res = await createContract({ ...minimal(), clientId: await clientIdOf() });

      expectProblem(res, "NOT_FOUND", 404);
      expect(await contractRowsOf(ownerA.id)).toHaveLength(0);
    });

    // §9 row 1
    it.each([
      ["an empty body", {}],
      ["an unknown field", { notes: "x" }],
      ["a bad currency", { currency: "XYZ" }],
      ["an empty title", { title: "  " }],
      ["a tax rate over 100%", { taxRateBps: 10001 }],
      [
        "51 milestones",
        {
          schedule: {
            billingType: "milestone",
            totalAmount: 51,
            milestones: Array.from({ length: 51 }, () => ({ title: "x", amount: 1 })),
          },
        },
      ],
      [
        "a negative total",
        { schedule: { billingType: "fixed", totalAmount: -1, milestones: [] } },
      ],
      [
        "a zero milestone amount",
        {
          schedule: { billingType: "fixed", totalAmount: 0, milestones: [{ title: "x", amount: 0 }] },
        },
      ],
      [
        "an unknown field in the schedule",
        { schedule: { billingType: "fixed", totalAmount: 0, milestones: [], extra: 1 } },
      ],
      ["a schedule without totalAmount", { schedule: { billingType: "fixed", milestones: [] } }],
    ])("refuses %s: 422 VALIDATION_FAILED with errors[]", async (_label, overrides) => {
      const body = Object.keys(overrides).length === 0 ? {} : { ...minimal(), ...overrides };

      const res = await createContract(body);

      expectProblem(res, "VALIDATION_FAILED", 422);
      expect(res.body.errors).toEqual(expect.arrayContaining([expect.anything()]));
      expect(await contractRowsOf(ownerA.id)).toHaveLength(0);
    });

    // §9 row 2
    it("refuses on_due_date without dueOn: 422 at schedule.milestones[i].dueOn, no number used", async () => {
      const res = await createContract({
        ...minimal(),
        schedule: {
          billingType: "milestone",
          totalAmount: 2,
          milestones: [
            { title: "Deposit", amount: 1 },
            { title: "Final", amount: 1, invoiceTrigger: "on_due_date" },
          ],
        },
      });

      expectProblem(res, "VALIDATION_FAILED", 422);
      expect(res.body.errors).toEqual([
        expect.objectContaining({ path: "schedule.milestones.1.dueOn" }),
      ]);
      expect(await contractRowsOf(ownerA.id)).toHaveLength(0);

      const next = await createContract(minimal());
      expect(next.body.number).toBe("CON-0001");
    });
  });

  describe("GET /contracts/:id", () => {
    it("returns the owner's draft", async () => {
      const created = await createContract({ ...minimal(), schedule: EXAMPLE_SCHEDULE });

      const res = await getContract(created.body.id);

      expect(res.status).toBe(200);
      expect(res.body).toEqual(created.body);
    });

    it("returns the current revision's signatures without evidence", async () => {
      const { contract, signature } = await insertSentContract(db, ownerA.id, clientA.id);

      const res = await getContract(contract.id);

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: "sent", revision: 1, problems: [] });
      expect(res.body.signatures).toEqual([
        {
          party: "owner",
          name: signature.signerName,
          email: signature.signerEmail,
          signedAt: signature.signedAt.toISOString(),
        },
      ]);
    });

    it("answers 404 for an unknown id and 422 for a malformed one", async () => {
      expectProblem(await getContract(randomUUID()), "NOT_FOUND", 404);
      expectProblem(await getContract("not-a-uuid"), "VALIDATION_FAILED", 422);
    });

    // §9 row 35
    it("hides another owner's contract", async () => {
      const created = await createContract(minimal());

      await expectOwnerIsolation(app, tokenB, created.body.id, [
        { method: "get", path: (id) => `/contracts/${id}` },
      ]);
    });
  });
});

import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { and, eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ActivityModule, activityEvents } from "@/core/activity/index.js";
import { IdempotencyCoreModule } from "@/core/idempotency/index.js";
import { MAX_MINOR_AMOUNT } from "@/core/money/index.js";
import { NumberingModule } from "@/core/numbering/index.js";
import { OutboxCoreModule } from "@/core/outbox/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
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
import { ProposalsModule } from "../proposals.module.js";
import { proposalLineItems, proposalMilestones, proposals } from "../proposals.tables.js";

const EXAMPLE_LINES = [
  { description: "Logo design", quantity: 1, unitAmount: 150000 },
  { description: "Brand guidelines (pages)", quantity: 12.5, unitAmount: 4000 },
];

const EXAMPLE_MILESTONES = [
  { title: "Deposit", amount: 50000, dueOn: "2027-01-05", invoiceTrigger: "on_due_date" },
  { title: "Delivery", amount: 140000 },
];

// TRD §9 rows 1, 2, 7, 26
describe("Create and get proposals", () => {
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
    ({ app } = await createAuthTestApp(db, {
      imports: [
        NumberingModule,
        ActivityModule,
        ProposalsModule,
        OutboxCoreModule.forRoot("api"),
        IdempotencyCoreModule.forRoot("api"),
      ],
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
    clientA = await insertClient(db, ownerA.id);
    tokenA = await issueAccessToken(app, ownerA.id);
    tokenB = await issueAccessToken(app, ownerB.id);
  });

  const http = () => request(app.getHttpServer());
  const minimal = () => ({ clientId: clientA.id, title: "Brand refresh", currency: "USD" });
  const example = () => ({
    ...minimal(),
    billingType: "milestone",
    discount: 10000,
    taxRateBps: 750,
    validUntilOn: "2027-01-31",
    lineItems: EXAMPLE_LINES,
    milestones: EXAMPLE_MILESTONES,
  });
  const createProposal = (
    body: object,
    { as = tokenA, key }: { as?: string; key?: string } = {},
  ) => {
    const req = http().post("/proposals").set(authHeader(as));
    if (key !== undefined) req.set("Idempotency-Key", key);
    return req.send(body);
  };
  const getProposal = (id: string, as = tokenA) =>
    http().get(`/proposals/${id}`).set(authHeader(as));

  const proposalRowsOf = (ownerId: string) =>
    db.select().from(proposals).where(eq(proposals.ownerId, ownerId));

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  describe("POST /proposals", () => {
    it("creates a draft from the minimal body with defaults and its problems", async () => {
      const res = await createProposal(minimal());

      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        id: expect.any(String),
        number: "PRO-0001",
        status: "draft",
        revision: 0,
        clientId: clientA.id,
        title: "Brand refresh",
        summary: null,
        terms: null,
        currency: "USD",
        billingType: "fixed",
        lineItems: [],
        milestones: [],
        subtotal: 0,
        discount: 0,
        taxRateBps: 0,
        tax: 0,
        total: 0,
        scheduleTarget: 0,
        scheduleTotal: 0,
        validUntilOn: null,
        expiresAt: null,
        problems: ["no_line_items", "no_milestones", "fixed_needs_one_milestone"],
        publicUrl: null,
        sentAt: null,
        viewedAt: null,
        acceptedAt: null,
        acceptedByName: null,
        declinedAt: null,
        declineReason: null,
        expiredAt: null,
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
      });
      expect(await proposalRowsOf(ownerA.id)).toHaveLength(1);
    });

    it("computes the TRD §6 totals from lines and schedule, with no problems", async () => {
      const res = await createProposal(example());

      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        billingType: "milestone",
        subtotal: 200000,
        discount: 10000,
        taxRateBps: 750,
        tax: 14250,
        total: 204250,
        scheduleTarget: 190000,
        scheduleTotal: 190000,
        validUntilOn: "2027-01-31",
        problems: [],
      });
      expect(res.body.lineItems).toEqual([
        { id: expect.any(String), ...EXAMPLE_LINES[0], amount: 150000 },
        { id: expect.any(String), ...EXAMPLE_LINES[1], amount: 50000 },
      ]);
      expect(res.body.milestones).toEqual([
        { id: expect.any(String), description: null, ...EXAMPLE_MILESTONES[0] },
        {
          id: expect.any(String),
          description: null,
          dueOn: null,
          invoiceTrigger: "on_completion",
          ...EXAMPLE_MILESTONES[1],
        },
      ]);

      const fetched = await getProposal(res.body.id);
      expect(fetched.status).toBe(200);
      expect(fetched.body).toEqual(res.body);
    });

    it("records proposal.created by the owner", async () => {
      const res = await createProposal(minimal());

      const activity = await db
        .select()
        .from(activityEvents)
        .where(eq(activityEvents.subjectId, res.body.id));
      expect(activity).toEqual([
        expect.objectContaining({
          ownerId: ownerA.id,
          subjectType: "proposal",
          action: "proposal.created",
          actor: "owner",
          data: { revision: 0 },
        }),
      ]);
    });

    it("trims text and stores empty optional text as null", async () => {
      const res = await createProposal({
        ...minimal(),
        title: "  Brand  ",
        summary: "",
        terms: "  ",
      });

      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ title: "Brand", summary: null, terms: null });
    });

    it("replays the first 201 for the same Idempotency-Key, creating one proposal", async () => {
      const first = await createProposal(example(), { key: "proposal-1" });
      const second = await createProposal(example(), { key: "proposal-1" });

      expect([first.status, second.status]).toEqual([201, 201]);
      expect(first.headers["idempotent-replayed"]).toBeUndefined();
      expect(second.headers["idempotent-replayed"]).toBe("true");
      expect(second.body).toEqual(first.body);
      expect(await proposalRowsOf(ownerA.id)).toHaveLength(1);
    });

    // §9 row 7
    it("gives two concurrent creates distinct numbers", async () => {
      const [first, second] = await Promise.all([
        createProposal(minimal()),
        createProposal(minimal()),
      ]);

      expect([first.status, second.status]).toEqual([201, 201]);
      expect(new Set([first.body.number, second.body.number])).toEqual(
        new Set(["PRO-0001", "PRO-0002"]),
      );
    });

    it("numbers each owner's proposals independently", async () => {
      const clientB = await insertClient(db, ownerB.id);
      await createProposal(minimal());

      const res = await createProposal({ ...minimal(), clientId: clientB.id }, { as: tokenB });

      expect(res.body.number).toBe("PRO-0001");
    });

    it("refuses an archived client: 409 CLIENT_ARCHIVED", async () => {
      const archived = await insertArchivedClient(db, ownerA.id);

      expectProblem(
        await createProposal({ ...minimal(), clientId: archived.id }),
        "CLIENT_ARCHIVED",
        409,
      );
      expect(await proposalRowsOf(ownerA.id)).toHaveLength(0);
    });

    // §9 row 26
    it.each([
      ["another owner's client", true],
      ["an unknown client", false],
    ])("answers 404 NOT_FOUND for %s", async (_label, otherOwners) => {
      const clientId = otherOwners ? (await insertClient(db, ownerB.id)).id : randomUUID();

      expectProblem(await createProposal({ ...minimal(), clientId }), "NOT_FOUND", 404);
      expect(await proposalRowsOf(ownerA.id)).toHaveLength(0);
    });

    it("answers 401 without a token", async () => {
      expectProblem(await http().post("/proposals").send({}), "UNAUTHORIZED", 401);
    });

    // §9 row 1
    it.each([
      ["an empty body", {}],
      ["an unknown field", { notes: "x" }],
      ["a lowercase currency", { currency: "usd" }],
      ["an unknown currency", { currency: "XYZ" }],
      ["an empty title", { title: "   " }],
      ["a status", { status: "sent" }],
      ["a totalAmount", { totalAmount: 100 }],
      ["a negative discount", { discount: -1 }],
      ["a fractional tax rate", { taxRateBps: 7.5 }],
      ["a tax rate over 100%", { taxRateBps: 10001 }],
      ["a bad date", { validUntilOn: "31/01/2027" }],
      [
        "a quantity with 4 decimals",
        { lineItems: [{ description: "x", quantity: 1.2345, unitAmount: 1 }] },
      ],
      ["a zero quantity", { lineItems: [{ description: "x", quantity: 0, unitAmount: 1 }] }],
      [
        "a negative unit amount",
        { lineItems: [{ description: "x", quantity: 1, unitAmount: -1 }] },
      ],
      [
        "101 lines",
        {
          lineItems: Array.from({ length: 101 }, () => ({
            description: "x",
            quantity: 1,
            unitAmount: 1,
          })),
        },
      ],
      [
        "51 milestones",
        { milestones: Array.from({ length: 51 }, () => ({ title: "x", amount: 1 })) },
      ],
      ["a zero milestone amount", { milestones: [{ title: "x", amount: 0 }] }],
      [
        "an unknown invoice trigger",
        { milestones: [{ title: "x", amount: 1, invoiceTrigger: "weekly" }] },
      ],
      [
        "a client-sent line amount",
        { lineItems: [{ description: "x", quantity: 1, unitAmount: 1, amount: 1 }] },
      ],
    ])("refuses %s: 422 VALIDATION_FAILED with errors[]", async (_label, overrides) => {
      const body = Object.keys(overrides).length === 0 ? {} : { ...minimal(), ...overrides };

      const res = await createProposal(body);

      expectProblem(res, "VALIDATION_FAILED", 422);
      expect(res.body.errors).toEqual(expect.arrayContaining([expect.anything()]));
      expect(await proposalRowsOf(ownerA.id)).toHaveLength(0);
    });

    // §9 row 2
    it.each([
      ["a discount over the subtotal", { lineItems: EXAMPLE_LINES, discount: 200001 }, "discount"],
      [
        "on_due_date without dueOn",
        {
          milestones: [
            { title: "Deposit", amount: 1 },
            { title: "Final", amount: 1, invoiceTrigger: "on_due_date" },
          ],
        },
        "milestones.1.dueOn",
      ],
      [
        "a line amount over MAX_MINOR_AMOUNT",
        { lineItems: [{ description: "x", quantity: 2, unitAmount: MAX_MINOR_AMOUNT }] },
        "lineItems.0",
      ],
      [
        "a subtotal over MAX_MINOR_AMOUNT",
        {
          lineItems: [
            { description: "x", quantity: 1, unitAmount: MAX_MINOR_AMOUNT },
            { description: "y", quantity: 1, unitAmount: 1 },
          ],
        },
        "lineItems",
      ],
      [
        "a schedule over MAX_MINOR_AMOUNT",
        {
          milestones: [
            { title: "x", amount: MAX_MINOR_AMOUNT },
            { title: "y", amount: 1 },
          ],
        },
        "milestones",
      ],
    ])("refuses %s: 422 at %j", async (_label, overrides, path) => {
      const res = await createProposal({ ...minimal(), ...overrides });

      expectProblem(res, "VALIDATION_FAILED", 422);
      expect(res.body.errors).toEqual([expect.objectContaining({ path })]);
      expect(await proposalRowsOf(ownerA.id)).toHaveLength(0);
    });

    it("doesn't use up a number when validation fails in the service", async () => {
      await createProposal({ ...minimal(), discount: 1 });

      expect((await createProposal(minimal())).body.number).toBe("PRO-0001");
    });
  });

  describe("GET /proposals/:id", () => {
    it("answers 404 NOT_FOUND for an unknown id", async () => {
      const res = await getProposal(randomUUID());

      expectProblem(res, "NOT_FOUND", 404);
      expect(res.body.detail).toBe("Proposal not found.");
    });

    // §9 row 26
    it("answers 404 NOT_FOUND for another owner's proposal, as for an unknown id", async () => {
      const created = await createProposal(example());

      const res = await getProposal(created.body.id, tokenB);

      expectProblem(res, "NOT_FOUND", 404);
      expect(res.body.detail).toBe("Proposal not found.");
    });

    it("answers 422 VALIDATION_FAILED for a malformed id", async () => {
      expectProblem(await getProposal("not-a-uuid"), "VALIDATION_FAILED", 422);
    });

    it("reports schedule_mismatch and valid_until_past against the owner's today", async () => {
      const created = await createProposal({
        ...example(),
        validUntilOn: "2020-01-01",
        milestones: [{ title: "All", amount: 1 }],
      });

      expect((await getProposal(created.body.id)).body.problems).toEqual([
        "schedule_mismatch",
        "valid_until_past",
      ]);
    });

    it("stores children only for its own proposal and owner", async () => {
      const created = await createProposal(example());

      const lines = await db
        .select()
        .from(proposalLineItems)
        .where(
          and(
            eq(proposalLineItems.proposalId, created.body.id),
            eq(proposalLineItems.ownerId, ownerA.id),
          ),
        );
      const milestones = await db
        .select()
        .from(proposalMilestones)
        .where(eq(proposalMilestones.proposalId, created.body.id));
      expect(lines.map((line) => [line.position, line.quantity])).toEqual([
        [0, "1.000"],
        [1, "12.500"],
      ]);
      expect(milestones.map((milestone) => milestone.ownerId)).toEqual([ownerA.id, ownerA.id]);
    });
  });
});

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
import { insertContract, insertSentContract } from "../../../../test/factories/contracts.js";
import { insertProposal } from "../../../../test/factories/proposals.js";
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
import { type ContractRow, contracts } from "../contracts.tables.js";

// TRD §9 rows 1, 2, 28 (edit), 35
describe("Update contract drafts", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let ownerA: UserRow;
  let ownerB: UserRow;
  let clientA: ClientRow;
  let tokenA: string;
  let tokenB: string;
  let draft: ContractRow;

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
    draft = await insertContract(db, ownerA.id, clientA.id);
  });

  const http = () => request(app.getHttpServer());
  const patchContract = (id: string, body: object, as = tokenA) =>
    http().patch(`/contracts/${id}`).set(authHeader(as)).send(body);

  const reload = async (id: string) => {
    const [row] = await db.select().from(contracts).where(eq(contracts.id, id));
    return row;
  };

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  it("updates the given fields and leaves the rest", async () => {
    const res = await patchContract(draft.id, { title: "Retainer", terms: "", taxRateBps: 0 });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: draft.id,
      status: "draft",
      title: "Retainer",
      terms: null,
      taxRateBps: 0,
      scope: draft.scope,
      currency: draft.currency,
      schedule: {
        billingType: draft.billingType,
        totalAmount: draft.totalAmount,
        milestones: draft.milestoneSchedule,
      },
    });
  });

  it("replaces the whole schedule and reports fixed_needs_one_milestone and schedule_mismatch", async () => {
    const res = await patchContract(draft.id, {
      schedule: {
        billingType: "fixed",
        totalAmount: 100000,
        milestones: [
          { title: "Half", amount: 40000 },
          { title: "Rest", amount: 40000, dueOn: "2027-02-01", invoiceTrigger: "on_due_date" },
        ],
      },
    });

    expect(res.status).toBe(200);
    expect(res.body.schedule).toEqual({
      billingType: "fixed",
      totalAmount: 100000,
      milestones: [
        {
          position: 0,
          title: "Half",
          description: null,
          amount: 40000,
          dueOn: null,
          invoiceTrigger: "on_completion",
        },
        {
          position: 1,
          title: "Rest",
          description: null,
          amount: 40000,
          dueOn: "2027-02-01",
          invoiceTrigger: "on_due_date",
        },
      ],
    });
    expect(res.body.scheduleTotal).toBe(80000);
    expect(res.body.problems).toEqual(["fixed_needs_one_milestone", "schedule_mismatch"]);
    expect((await reload(draft.id))?.milestoneSchedule).toHaveLength(2);
  });

  it("clears the schedule with an empty milestone list", async () => {
    const res = await patchContract(draft.id, {
      schedule: { billingType: "milestone", totalAmount: 0, milestones: [] },
    });

    expect(res.status).toBe(200);
    expect(res.body.schedule.milestones).toEqual([]);
    expect(res.body.problems).toEqual(["zero_total", "no_milestones"]);
  });

  it("records contract.updated by the owner", async () => {
    await patchContract(draft.id, { title: "Retainer" });

    const events = await db
      .select()
      .from(activityEvents)
      .where(and(eq(activityEvents.subjectType, "contract"), eq(activityEvents.subjectId, draft.id)));
    expect(events).toEqual([
      expect.objectContaining({ action: "contract.updated", actor: "owner" }),
    ]);
  });

  it("moves a manual draft to another active client", async () => {
    const other = await insertClient(db, ownerA.id);

    const res = await patchContract(draft.id, { clientId: other.id });

    expect(res.status).toBe(200);
    expect(res.body.clientId).toBe(other.id);
  });

  it("refuses an archived client: 409 CLIENT_ARCHIVED", async () => {
    const archived = await insertArchivedClient(db, ownerA.id);

    expectProblem(await patchContract(draft.id, { clientId: archived.id }), "CLIENT_ARCHIVED", 409);
    expect((await reload(draft.id))?.clientId).toBe(clientA.id);
  });

  // §9 row 35
  it("refuses another owner's client: 404", async () => {
    const foreign = await insertClient(db, ownerB.id);

    expectProblem(await patchContract(draft.id, { clientId: foreign.id }), "NOT_FOUND", 404);
    expect((await reload(draft.id))?.clientId).toBe(clientA.id);
  });

  describe("a draft from a proposal", () => {
    let fromProposal: ContractRow;

    beforeEach(async () => {
      const { proposal } = await insertProposal(db, ownerA.id, clientA.id);
      fromProposal = await insertContract(db, ownerA.id, clientA.id, { proposalId: proposal.id });
    });

    // §9 row 2
    it("refuses a client change: 422 at clientId", async () => {
      const other = await insertClient(db, ownerA.id);

      const res = await patchContract(fromProposal.id, { clientId: other.id });

      expectProblem(res, "VALIDATION_FAILED", 422);
      expect(res.body.errors).toEqual([expect.objectContaining({ path: "clientId" })]);
      expect((await reload(fromProposal.id))?.clientId).toBe(clientA.id);
    });

    it("accepts its own clientId and other edits", async () => {
      const res = await patchContract(fromProposal.id, { clientId: clientA.id, title: "Edited" });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ clientId: clientA.id, title: "Edited" });
    });
  });

  // §9 row 2
  it("refuses on_due_date without dueOn: 422 at schedule.milestones[i].dueOn", async () => {
    const res = await patchContract(draft.id, {
      schedule: {
        billingType: "fixed",
        totalAmount: 1,
        milestones: [{ title: "All", amount: 1, invoiceTrigger: "on_due_date" }],
      },
    });

    expectProblem(res, "VALIDATION_FAILED", 422);
    expect(res.body.errors).toEqual([
      expect.objectContaining({ path: "schedule.milestones.0.dueOn" }),
    ]);
    expect((await reload(draft.id))?.milestoneSchedule).toEqual(draft.milestoneSchedule);
  });

  // §9 row 1
  it.each([
    ["an empty body", {}],
    ["an unknown field", { status: "sent" }],
    ["a bad currency", { currency: "usd" }],
    ["a partial schedule", { schedule: { milestones: [] } }],
  ])("refuses %s: 422 VALIDATION_FAILED", async (_label, body) => {
    expectProblem(await patchContract(draft.id, body), "VALIDATION_FAILED", 422);
  });

  // §9 row 28
  it.each([
    ["sent", async () => (await insertSentContract(db, ownerA.id, clientA.id)).contract],
    [
      "void",
      () => insertContract(db, ownerA.id, clientA.id, { status: "void", voidedAt: new Date() }),
    ],
  ])("refuses to edit a %s contract: 409 CONTRACT_INVALID_STATE", async (_status, insert) => {
    const contract = await insert();

    const res = await patchContract(contract.id, { title: "Changed" });

    expectProblem(res, "CONTRACT_INVALID_STATE", 409);
    expect((await reload(contract.id))?.title).toBe(contract.title);
  });

  it("answers 404 for an unknown contract", async () => {
    expectProblem(await patchContract(randomUUID(), { title: "x" }), "NOT_FOUND", 404);
  });

  // §9 row 35
  it("hides another owner's draft and leaves it unchanged", async () => {
    await expectOwnerIsolation(app, tokenB, draft.id, [
      { method: "patch", path: (id) => `/contracts/${id}`, body: { title: "Hijacked" } },
    ]);

    const row = await reload(draft.id);
    expect(row?.title).toBe(draft.title);
    expect(row?.updatedAt).toEqual(draft.updatedAt);
  });
});

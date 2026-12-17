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
import { insertClient } from "../../../../test/factories/clients.js";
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

// TRD §9 rows 28 (delete), 35
describe("Delete contract drafts", () => {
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
  const deleteContract = (id: string, as = tokenA) =>
    http().delete(`/contracts/${id}`).set(authHeader(as));

  const exists = async (id: string) =>
    (await db.select().from(contracts).where(eq(contracts.id, id))).length === 1;
  const activityOf = (id: string) =>
    db
      .select()
      .from(activityEvents)
      .where(and(eq(activityEvents.subjectType, "contract"), eq(activityEvents.subjectId, id)));

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  it("deletes a never-sent manual draft and its activity: 204", async () => {
    const created = await http()
      .post("/contracts")
      .set(authHeader(tokenA))
      .send({ clientId: clientA.id, title: "Scratch", currency: "USD" });
    const id: string = created.body.id;
    expect(await activityOf(id)).toHaveLength(1);

    const res = await deleteContract(id);

    expect(res.status).toBe(204);
    expect(res.text).toBe("");
    expect(await exists(id)).toBe(false);
    expect(await activityOf(id)).toEqual([]);
    expectProblem(await http().get(`/contracts/${id}`).set(authHeader(tokenA)), "NOT_FOUND", 404);
  });

  // §9 row 28
  it.each<[string, () => Promise<ContractRow>]>([
    [
      "a draft from a proposal",
      async () => {
        const { proposal } = await insertProposal(db, ownerA.id, clientA.id);
        return insertContract(db, ownerA.id, clientA.id, { proposalId: proposal.id });
      },
    ],
    [
      "a draft that was sent before",
      () => insertContract(db, ownerA.id, clientA.id, { revision: 1 }),
    ],
    ["a sent contract", async () => (await insertSentContract(db, ownerA.id, clientA.id)).contract],
    [
      "a void contract",
      () => insertContract(db, ownerA.id, clientA.id, { status: "void", voidedAt: new Date() }),
    ],
  ])("refuses %s: 409 CONTRACT_INVALID_STATE", async (_label, insert) => {
    const contract = await insert();

    const res = await deleteContract(contract.id);

    expectProblem(res, "CONTRACT_INVALID_STATE", 409);
    expect(res.body.detail).toEqual(expect.any(String));
    expect(await exists(contract.id)).toBe(true);
  });

  it("says why a proposal-based or sent-before draft can't be deleted", async () => {
    const { proposal } = await insertProposal(db, ownerA.id, clientA.id);
    const fromProposal = await insertContract(db, ownerA.id, clientA.id, {
      proposalId: proposal.id,
    });
    const sentBefore = await insertContract(db, ownerA.id, clientA.id, { revision: 1 });

    expect((await deleteContract(fromProposal.id)).body.detail).toMatch(/proposal/);
    expect((await deleteContract(sentBefore.id)).body.detail).toMatch(/sent before/);
  });

  it("answers 404 for an unknown contract", async () => {
    expectProblem(await deleteContract(randomUUID()), "NOT_FOUND", 404);
  });

  // §9 row 35
  it("hides another owner's draft and keeps it", async () => {
    const draft = await insertContract(db, ownerA.id, clientA.id);

    await expectOwnerIsolation(app, tokenB, draft.id, [
      { method: "delete", path: (id) => `/contracts/${id}` },
    ]);

    expect(await exists(draft.id)).toBe(true);
  });
});

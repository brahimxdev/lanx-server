import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ActivityRecorder } from "@/core/activity/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertContract } from "../../../../test/factories/contracts.js";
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

interface ActivityItem {
  id: string;
  action: string;
}

describe("Contract activity", () => {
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
  const activityOf = (id: string, query: Record<string, string | number> = {}, as = tokenA) =>
    http().get(`/contracts/${id}/activity`).query(query).set(authHeader(as));

  const createAndUpdate = async (): Promise<string> => {
    const created = await http()
      .post("/contracts")
      .set(authHeader(tokenA))
      .send({ clientId: clientA.id, title: "Maintenance agreement", currency: "USD" });
    expect(created.status).toBe(201);
    const updated = await http()
      .patch(`/contracts/${created.body.id}`)
      .set(authHeader(tokenA))
      .send({ title: "Maintenance agreement v2" });
    expect(updated.status).toBe(200);
    return created.body.id;
  };

  it("lists contract.updated then contract.created, newest first", async () => {
    const id = await createAndUpdate();

    const res = await activityOf(id);

    expect(res.status).toBe(200);
    expect(res.body.nextCursor).toBeNull();
    expect(res.body.data).toEqual([
      {
        id: expect.any(String),
        action: "contract.updated",
        actor: "owner",
        occurredAt: expect.any(String),
        data: { revision: 0 },
      },
      {
        id: expect.any(String),
        action: "contract.created",
        actor: "owner",
        occurredAt: expect.any(String),
        data: { revision: 0 },
      },
    ]);
  });

  it("pages with a cursor", async () => {
    const id = await createAndUpdate();

    const first = await activityOf(id, { limit: 1 });
    const second = await activityOf(id, { limit: 1, cursor: first.body.nextCursor });

    expect(first.body.data.map((e: ActivityItem) => e.action)).toEqual(["contract.updated"]);
    expect(first.body.nextCursor).toEqual(expect.any(String));
    expect(second.body.data.map((e: ActivityItem) => e.action)).toEqual(["contract.created"]);
    expect(second.body.nextCursor).toBeNull();
  });

  it("lists only this contract's events", async () => {
    const id = await createAndUpdate();
    await createAndUpdate();

    const res = await activityOf(id);

    expect(res.body.data).toHaveLength(2);
  });

  it("returns an empty timeline for a contract with no events", async () => {
    const contract = await insertContract(db, ownerA.id, clientA.id);

    const res = await activityOf(contract.id);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: [], nextCursor: null });
  });

  it("answers 404 for an unknown contract", async () => {
    const res = await activityOf(randomUUID());
    expect(res.status).toBe(404);
    expect(res.body.errorCode).toBe("NOT_FOUND");
  });

  it("answers 404 to another owner, even when events exist", async () => {
    const id = await createAndUpdate();
    const recorder = app.get(ActivityRecorder);
    await db.transaction((tx) =>
      recorder.record(tx, {
        ownerId: ownerB.id,
        subjectType: "contract",
        subjectId: id,
        action: "contract.updated",
        actor: "owner",
      }),
    );

    await expectOwnerIsolation(app, tokenB, id, [
      { method: "get", path: (contractId) => `/contracts/${contractId}/activity` },
    ]);
  });

  it.each([[{ limit: 0 }], [{ limit: 101 }], [{ sort: "oldest" }]])(
    "rejects %j with 422",
    async (query) => {
      const contract = await insertContract(db, ownerA.id, clientA.id);
      const res = await activityOf(contract.id, query);
      expect(res.status).toBe(422);
    },
  );

  it("answers 422 for a malformed id", async () => {
    const res = await activityOf("not-a-uuid");
    expect(res.status).toBe(422);
  });
});

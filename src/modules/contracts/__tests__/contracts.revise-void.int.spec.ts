import { randomUUID } from "node:crypto";
import { type INestApplication, Logger } from "@nestjs/common";
import { asc, eq, sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { activityEvents } from "@/core/activity/index.js";
import { DomainEvents } from "@/core/outbox/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertContract, insertSentContract } from "../../../../test/factories/contracts.js";
import { insertBusinessProfile, insertVerifiedUser } from "../../../../test/factories/users.js";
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
import { ContractsService } from "../contracts.service.js";
import { contractSignatures, contracts } from "../contracts.tables.js";

const PUBLIC_URL = /^https:\/\/app\.lanx\.example\/p\/contracts\/[A-Za-z0-9_-]{43}$/;

// TRD §9 rows 28 (revise, void), 30 (owner side), 35
describe("Revise and void contracts", () => {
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
    ({ app, clock } = await createContractsTestApp(db));
  });

  afterAll(async () => {
    await app.close();
    await redis.quit();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    await flushTestRedis(redis);
    clock.set(new Date("2026-12-17T10:05:00.000Z"));
    ownerA = await insertVerifiedUser(db);
    ownerB = await insertVerifiedUser(db);
    await insertBusinessProfile(db, ownerA.id, { businessName: "Ada Studio" });
    clientA = await insertClient(db, ownerA.id);
    tokenA = await issueAccessToken(app, ownerA.id);
    tokenB = await issueAccessToken(app, ownerB.id);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const http = () => request(app.getHttpServer());
  const sendContract = (id: string) =>
    http()
      .post(`/contracts/${id}/send`)
      .set(authHeader(tokenA))
      .set("Idempotency-Key", randomUUID())
      .send({ name: "Ada Obi", agree: true });
  const reviseContract = (id: string) =>
    http().post(`/contracts/${id}/revise`).set(authHeader(tokenA)).send();
  const voidContract = (id: string, body: object = {}) =>
    http().post(`/contracts/${id}/void`).set(authHeader(tokenA)).send(body);

  const sentContract = (overrides = {}) =>
    insertSentContract(db, ownerA.id, clientA.id, overrides).then(({ contract }) => contract);
  const reload = async (id: string) => {
    const [row] = await db.select().from(contracts).where(eq(contracts.id, id));
    return row;
  };
  const signaturesOf = (id: string) =>
    db
      .select()
      .from(contractSignatures)
      .where(eq(contractSignatures.contractId, id))
      .orderBy(asc(contractSignatures.revision));
  const actionsOf = async (id: string) =>
    (await db.select().from(activityEvents).where(eq(activityEvents.subjectId, id))).map(
      (event) => event.action,
    );
  const outboxMessages = async () => {
    const { rows } = await db.execute<{ topic: string; key: string; payload: unknown }>(
      sql`select topic, key, payload from nest_outbox.messages order by seq`,
    );
    return rows;
  };

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  describe("revise", () => {
    // §9 row 30 (owner side)
    it("takes a sent contract back to draft, revokes the link and keeps the signatures", async () => {
      const contract = await sentContract();

      const res = await reviseContract(contract.id);

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        status: "draft",
        revision: 1,
        contentHash: null,
        publicUrl: null,
        viewedAt: null,
      });
      const stored = await reload(contract.id);
      expect(stored).toMatchObject({
        publicTokenRevokedAt: clock.now(),
        publicTokenHash: contract.publicTokenHash,
      });
      expect(await signaturesOf(contract.id)).toHaveLength(1);
      expect(await actionsOf(contract.id)).toEqual(["contract.revised"]);
      expect(await outboxMessages()).toEqual([]);
    });

    it("answers 200 unchanged for a draft", async () => {
      const contract = await sentContract();
      await reviseContract(contract.id);
      const before = await reload(contract.id);

      const res = await reviseContract(contract.id);

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: "draft", revision: 1 });
      expect(await reload(contract.id)).toEqual(before);
      expect(await actionsOf(contract.id)).toEqual(["contract.revised"]);
    });

    // §9 row 28
    it.each([
      ["signed", { status: "signed" as const, signedAt: new Date() }],
      ["void", { status: "void" as const, voidedAt: new Date() }],
    ])("refuses a %s contract: 409 CONTRACT_INVALID_STATE", async (_, overrides) => {
      const contract = await sentContract(overrides);

      expectProblem(await reviseContract(contract.id), "CONTRACT_INVALID_STATE", 409);
      expect(await reload(contract.id)).toEqual(contract);
    });

    it("resends as revision 2 with a new hash and signature, keeping revision 1's", async () => {
      const draft = await insertContract(db, ownerA.id, clientA.id);
      const first = await sendContract(draft.id);
      await reviseContract(draft.id);
      await http()
        .patch(`/contracts/${draft.id}`)
        .set(authHeader(tokenA))
        .send({ title: "Revised agreement" })
        .expect(200);

      const second = await sendContract(draft.id);

      expect(second.status).toBe(200);
      expect(second.body).toMatchObject({ status: "sent", revision: 2 });
      expect(second.body.contentHash).toMatch(/^[0-9a-f]{64}$/);
      expect(second.body.contentHash).not.toBe(first.body.contentHash);
      expect(second.body.publicUrl).toMatch(PUBLIC_URL);
      expect(second.body.publicUrl).not.toBe(first.body.publicUrl);
      expect(second.body.signatures).toHaveLength(1);

      const signatures = await signaturesOf(draft.id);
      expect(signatures.map(({ revision, party, contentHash }) => ({ revision, party, contentHash })))
        .toEqual([
          { revision: 1, party: "owner", contentHash: first.body.contentHash },
          { revision: 2, party: "owner", contentHash: second.body.contentHash },
        ]);
      expect((await reload(draft.id))?.publicTokenRevokedAt).toBeNull();
    });
  });

  describe("void", () => {
    it("voids a draft without a link: no revocation, contract.voided emitted", async () => {
      const draft = await insertContract(db, ownerA.id, clientA.id);

      const res = await voidContract(draft.id, { reason: "Client went elsewhere" });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        status: "void",
        voidedAt: clock.now().toISOString(),
        voidReason: "Client went elsewhere",
        publicUrl: null,
      });
      expect(await reload(draft.id)).toMatchObject({ publicTokenRevokedAt: null });
      expect(await actionsOf(draft.id)).toEqual(["contract.voided"]);
      expect(await outboxMessages()).toEqual([
        {
          topic: "contract.voided",
          key: draft.id,
          payload: { contractId: draft.id, ownerId: ownerA.id, revision: 0 },
        },
      ]);
    });

    // §9 row 30 (owner side)
    it("voids a sent contract, revokes its link and keeps its signature", async () => {
      const contract = await sentContract();

      const res = await voidContract(contract.id);

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: "void", voidReason: null, publicUrl: null });
      expect(await reload(contract.id)).toMatchObject({
        publicTokenRevokedAt: clock.now(),
        publicTokenHash: contract.publicTokenHash,
      });
      expect(await signaturesOf(contract.id)).toHaveLength(1);
      expect(await outboxMessages()).toEqual([
        expect.objectContaining({
          topic: "contract.voided",
          payload: { contractId: contract.id, ownerId: ownerA.id, revision: 1 },
        }),
      ]);
    });

    it("answers 200 unchanged when already void, with one event", async () => {
      const contract = await sentContract();
      await voidContract(contract.id, { reason: "First" });
      const before = await reload(contract.id);

      const res = await voidContract(contract.id, { reason: "Second" });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: "void", voidReason: "First" });
      expect(await reload(contract.id)).toEqual(before);
      expect(await outboxMessages()).toHaveLength(1);
    });

    // §9 row 28
    it("refuses a signed contract: 409 CONTRACT_INVALID_STATE", async () => {
      const contract = await sentContract({ status: "signed", signedAt: new Date() });

      expectProblem(await voidContract(contract.id), "CONTRACT_INVALID_STATE", 409);
      expect(await reload(contract.id)).toEqual(contract);
      expect(await outboxMessages()).toEqual([]);
    });

    it("refuses an unknown field: 422 VALIDATION_FAILED", async () => {
      const contract = await sentContract();

      expectProblem(await voidContract(contract.id, { note: "x" }), "VALIDATION_FAILED", 422);
      expect(await reload(contract.id)).toEqual(contract);
    });

    it("writes nothing when the transaction rolls back after the event was added", async () => {
      const contract = await sentContract();
      const events: DomainEvents = app.get(ContractsService, { strict: false })["events"];
      const add = events.add.bind(events);
      vi.spyOn(events, "add").mockImplementationOnce(async (...args) => {
        await add(...args);
        throw new Error("Failure after the event was added");
      });
      vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);

      expect((await voidContract(contract.id)).status).toBe(500);

      expect(await reload(contract.id)).toEqual(contract);
      expect(await outboxMessages()).toEqual([]);
      expect(await actionsOf(contract.id)).toEqual([]);
    });
  });

  it("answers 404 NOT_FOUND for an unknown id", async () => {
    expectProblem(await reviseContract(randomUUID()), "NOT_FOUND", 404);
    expectProblem(await voidContract(randomUUID()), "NOT_FOUND", 404);
  });

  // §9 row 35
  it("hides A's contract from B's revise and void, leaving it unchanged", async () => {
    const contract = await sentContract();

    await expectOwnerIsolation(app, tokenB, contract.id, [
      { method: "post", path: (id) => `/contracts/${id}/revise` },
      { method: "post", path: (id) => `/contracts/${id}/void`, body: {} },
    ]);

    expect(await reload(contract.id)).toEqual(contract);
    expect(await outboxMessages()).toEqual([]);
    expect(await actionsOf(contract.id)).toEqual([]);
  });
});

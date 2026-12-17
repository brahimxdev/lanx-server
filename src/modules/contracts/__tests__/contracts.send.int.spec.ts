import { randomUUID } from "node:crypto";
import { type INestApplication, Logger } from "@nestjs/common";
import { eq, sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { activityEvents } from "@/core/activity/index.js";
import { DomainEvents } from "@/core/outbox/index.js";
import { PublicLinksService } from "@/core/public-links/index.js";
import { type ClientRow, clients } from "@/modules/clients/clients.tables.js";
import { businessProfiles, type UserRow } from "@/modules/users/users.tables.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
import { TEST_PUBLIC_LINKS_CONFIG } from "../../../../test/fakes/public-links-config.js";
import { insertArchivedClient, insertClient } from "../../../../test/factories/clients.js";
import { insertContract, insertSentContract } from "../../../../test/factories/contracts.js";
import { insertReadyFile } from "../../../../test/factories/files.js";
import {
  insertBusinessProfile,
  insertUser,
  insertVerifiedUser,
} from "../../../../test/factories/users.js";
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
import { CONSENT_VERSION } from "../domain/consent.js";

const PUBLIC_URL = /^https:\/\/app\.lanx\.example\/p\/contracts\/[A-Za-z0-9_-]{43}$/;
const SIGNATURE = { name: "Ada Obi", agree: true };

// TRD §9 rows 4, 5, 6, 24, 28 (send), 31, 33, 34, 35
describe("Send contracts", () => {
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
  const sendContract = (
    id: string,
    {
      as = tokenA,
      key = randomUUID(),
      body = SIGNATURE,
    }: { as?: string; key?: string | null; body?: object } = {},
  ) => {
    const req = http()
      .post(`/contracts/${id}/send`)
      .set(authHeader(as))
      .set("User-Agent", "LanxTest/1.0");
    if (key !== null) req.set("Idempotency-Key", key);
    return req.send(body);
  };
  const getContract = (id: string) => http().get(`/contracts/${id}`).set(authHeader(tokenA));

  const insertDraft = () => insertContract(db, ownerA.id, clientA.id);
  const reload = async (id: string) => {
    const [row] = await db.select().from(contracts).where(eq(contracts.id, id));
    return row;
  };
  const signaturesOf = (id: string) =>
    db.select().from(contractSignatures).where(eq(contractSignatures.contractId, id));
  const activityOf = (id: string) =>
    db.select().from(activityEvents).where(eq(activityEvents.subjectId, id));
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

  it("sends a ready draft: 200, revision 1, hash, publicUrl, the owner's signature, activity", async () => {
    const draft = await insertDraft();

    const res = await sendContract(draft.id);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: draft.id,
      status: "sent",
      revision: 1,
      sentAt: clock.now().toISOString(),
      viewedAt: null,
      problems: [],
      signatures: [
        {
          party: "owner",
          name: "Ada Obi",
          email: ownerA.email,
          signedAt: clock.now().toISOString(),
        },
      ],
    });
    expect(res.body.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(res.body.publicUrl).toMatch(PUBLIC_URL);
    expect(await activityOf(draft.id)).toEqual([
      expect.objectContaining({ action: "contract.sent", actor: "owner", data: { revision: 1 } }),
    ]);

    const fetched = await getContract(draft.id);
    expect(fetched.body.publicUrl).toBe(res.body.publicUrl);
    expect(fetched.body.signatures).toEqual(res.body.signatures);
  });

  it("stores IP, user agent, consent version and the hash on the owner's signature, never in the response", async () => {
    const draft = await insertDraft();

    const res = await sendContract(draft.id);

    const [signature, ...rest] = await signaturesOf(draft.id);
    expect(rest).toEqual([]);
    expect(signature).toMatchObject({
      ownerId: ownerA.id,
      revision: 1,
      party: "owner",
      signerName: "Ada Obi",
      signerEmail: ownerA.email,
      userAgent: "LanxTest/1.0",
      consentVersion: CONSENT_VERSION,
      contentHash: res.body.contentHash,
    });
    expect(signature?.ip).toMatch(/127\.0\.0\.1|::1/);
    expect((await reload(draft.id))?.contentHash).toBe(res.body.contentHash);

    const body = JSON.stringify(res.body);
    for (const leaked of ["LanxTest", CONSENT_VERSION, "127.0.0.1", "publicToken", "Snapshot"]) {
      expect(body).not.toContain(leaked);
    }
  });

  // §9 row 24: send only writes the outbox, so no queue is involved.
  it("writes contract.sent to the outbox on commit", async () => {
    const draft = await insertDraft();

    await sendContract(draft.id);

    expect(await outboxMessages()).toEqual([
      {
        topic: "contract.sent",
        key: draft.id,
        payload: { contractId: draft.id, ownerId: ownerA.id, revision: 1 },
      },
    ]);
  });

  it("writes nothing when the transaction rolls back after the event was added", async () => {
    const draft = await insertDraft();
    const events: DomainEvents = app.get(ContractsService, { strict: false })["events"];
    const add = events.add.bind(events);
    vi.spyOn(events, "add").mockImplementationOnce(async (...args) => {
      await add(...args);
      throw new Error("Failure after the event was added");
    });
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);

    expect((await sendContract(draft.id)).status).toBe(500);

    expect(await reload(draft.id)).toMatchObject({ status: "draft", revision: 0, contentHash: null });
    expect(await outboxMessages()).toEqual([]);
    expect(await signaturesOf(draft.id)).toEqual([]);
    expect(await activityOf(draft.id)).toHaveLength(0);
  });

  describe("guards", () => {
    it("refuses an unverified owner: 403 EMAIL_NOT_VERIFIED", async () => {
      const unverified = await insertUser(db);
      const client = await insertClient(db, unverified.id);
      const contract = await insertContract(db, unverified.id, client.id);

      expectProblem(
        await sendContract(contract.id, { as: await issueAccessToken(app, unverified.id) }),
        "EMAIL_NOT_VERIFIED",
        403,
      );
      expect(await reload(contract.id)).toMatchObject({ status: "draft" });
    });

    // §9 row 6
    it("refuses a send without Idempotency-Key: 400 IDEMPOTENCY_KEY_REQUIRED", async () => {
      const draft = await insertDraft();

      expectProblem(await sendContract(draft.id, { key: null }), "IDEMPOTENCY_KEY_REQUIRED", 400);
      expect(await reload(draft.id)).toMatchObject({ status: "draft" });
    });

    // §9 row 5
    it("replays the first 200 for the same key, with one signature and one event", async () => {
      const draft = await insertDraft();
      const key = randomUUID();

      const first = await sendContract(draft.id, { key });
      const second = await sendContract(draft.id, { key });

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(second.headers["idempotent-replayed"]).toBe("true");
      expect(second.body).toEqual(first.body);
      expect(await signaturesOf(draft.id)).toHaveLength(1);
      expect(await outboxMessages()).toHaveLength(1);
    });

    it.each([
      ["agree: false", { name: "Ada Obi", agree: false }],
      ["no agree", { name: "Ada Obi" }],
      ["an empty name", { name: "  ", agree: true }],
      ["no body", {}],
    ])("refuses %s: 422 VALIDATION_FAILED", async (_, body) => {
      const draft = await insertDraft();

      expectProblem(await sendContract(draft.id, { body }), "VALIDATION_FAILED", 422);
      expect(await reload(draft.id)).toMatchObject({ status: "draft" });
    });
  });

  it("refuses an unready draft: 422 CONTRACT_NOT_SENDABLE with problems", async () => {
    const contract = await insertContract(db, ownerA.id, clientA.id, {
      scope: null,
      billingType: "fixed",
      totalAmount: 0,
      milestoneSchedule: [],
    });

    const res = await sendContract(contract.id);

    expectProblem(res, "CONTRACT_NOT_SENDABLE", 422);
    expect(res.body.problems).toEqual([
      "no_scope",
      "zero_total",
      "no_milestones",
      "fixed_needs_one_milestone",
    ]);
    expect(await reload(contract.id)).toMatchObject({ status: "draft", revision: 0 });
  });

  // §9 row 33
  it("refuses an archived client: 409 CLIENT_ARCHIVED, still a draft", async () => {
    const archived = await insertArchivedClient(db, ownerA.id);
    const contract = await insertContract(db, ownerA.id, archived.id);

    expectProblem(await sendContract(contract.id), "CLIENT_ARCHIVED", 409);
    expect(await reload(contract.id)).toMatchObject({ status: "draft", clientSnapshot: null });
  });

  // §9 row 28
  it.each([
    ["sent", {}],
    ["signed", { status: "signed" as const, signedAt: new Date() }],
    ["void", { status: "void" as const, voidedAt: new Date() }],
  ])("refuses a %s contract: 409 CONTRACT_INVALID_STATE", async (_, overrides) => {
    const { contract } = await insertSentContract(db, ownerA.id, clientA.id, overrides);

    expectProblem(await sendContract(contract.id), "CONTRACT_INVALID_STATE", 409);
    expect(await reload(contract.id)).toEqual(contract);
    expect(await outboxMessages()).toEqual([]);
  });

  // §9 row 4
  it("serialises a concurrent PATCH and send: one outcome, never an edit after send", async () => {
    const draft = await insertDraft();

    const [patched, sent] = await Promise.all([
      http().patch(`/contracts/${draft.id}`).set(authHeader(tokenA)).send({ title: "Edited" }),
      sendContract(draft.id),
    ]);

    expect(sent.status).toBe(200);
    const stored = await reload(draft.id);
    expect(stored?.status).toBe("sent");
    if (patched.status === 200) {
      expect(sent.body.title).toBe("Edited");
      expect(stored?.title).toBe("Edited");
    } else {
      expectProblem(patched, "CONTRACT_INVALID_STATE", 409);
      expect(sent.body.title).toBe(draft.title);
      expect(stored?.title).toBe(draft.title);
    }
  });

  // §9 row 34
  it("keeps the snapshots and the hash when the client and business profile change after send", async () => {
    const logo = await insertReadyFile(db, ownerA.id, "logo");
    await db
      .update(businessProfiles)
      .set({ logoFileId: logo.id })
      .where(eq(businessProfiles.ownerId, ownerA.id));
    const draft = await insertDraft();
    await sendContract(draft.id);
    const before = await reload(draft.id);
    expect(before?.clientSnapshot).toMatchObject({ email: clientA.email });
    expect(before?.senderSnapshot).toMatchObject({
      businessName: "Ada Studio",
      email: ownerA.email,
      logoFileId: logo.id,
    });

    await db
      .update(clients)
      .set({ companyName: "Renamed Ltd", email: "new@acme.example" })
      .where(eq(clients.id, clientA.id));
    await db
      .update(businessProfiles)
      .set({ businessName: "Renamed Studio", logoFileId: null })
      .where(eq(businessProfiles.ownerId, ownerA.id));

    const after = await reload(draft.id);
    expect(after?.clientSnapshot).toEqual(before?.clientSnapshot);
    expect(after?.senderSnapshot).toEqual(before?.senderSnapshot);
    expect(after?.contentHash).toBe(before?.contentHash);
    expect((await getContract(draft.id)).body.contentHash).toBe(before?.contentHash);
  });

  // §9 row 31
  it("answers publicUrl null and logs the id when the ciphertext can't be revealed", async () => {
    const foreignKey = new PublicLinksService({
      ...TEST_PUBLIC_LINKS_CONFIG,
      encryptionKey: Buffer.alloc(32, 9),
    });
    const { contract } = await insertSentContract(db, ownerA.id, clientA.id, {
      publicTokenCiphertext: foreignKey.issue().ciphertext,
    });
    const logged = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);

    const res = await getContract(contract.id);

    expect(res.status).toBe(200);
    expect(res.body.publicUrl).toBeNull();
    expect(logged).toHaveBeenCalledWith(expect.any(String), { contractId: contract.id });
  });

  it("answers 404 NOT_FOUND for an unknown id", async () => {
    expectProblem(await sendContract(randomUUID()), "NOT_FOUND", 404);
  });

  // §9 row 35
  it("hides A's contract from B's send, leaving it a draft", async () => {
    const draft = await insertDraft();

    await expectOwnerIsolation(app, tokenB, draft.id, [
      {
        method: "post",
        path: (id) => `/contracts/${id}/send`,
        body: SIGNATURE,
        headers: { "Idempotency-Key": randomUUID() },
      },
    ]);

    expect(await reload(draft.id)).toEqual(draft);
    expect(await signaturesOf(draft.id)).toEqual([]);
    expect(await outboxMessages()).toEqual([]);
    expect(await activityOf(draft.id)).toHaveLength(0);
  });
});

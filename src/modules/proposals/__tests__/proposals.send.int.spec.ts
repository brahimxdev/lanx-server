import { randomUUID } from "node:crypto";
import { type INestApplication, Logger } from "@nestjs/common";
import { eq, sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityModule, activityEvents } from "@/core/activity/index.js";
import { IdempotencyCoreModule } from "@/core/idempotency/index.js";
import { NumberingModule } from "@/core/numbering/index.js";
import { DomainEvents, OutboxCoreModule } from "@/core/outbox/index.js";
import { PublicLinksService } from "@/core/public-links/index.js";
import { clients, type ClientRow } from "@/modules/clients/clients.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
import { TEST_PUBLIC_LINKS_CONFIG } from "../../../../test/fakes/public-links-config.js";
import { insertArchivedClient, insertClient } from "../../../../test/factories/clients.js";
import { insertProposal, insertSentProposal } from "../../../../test/factories/proposals.js";
import {
  insertBusinessProfile,
  insertUser,
  insertVerifiedUser,
} from "../../../../test/factories/users.js";
import { createAuthTestApp } from "../../../../test/helpers/auth-app.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import { expectOwnerIsolation } from "../../../../test/helpers/ownership.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";
import { ProposalsModule } from "../proposals.module.js";
import { proposals } from "../proposals.tables.js";

const PUBLIC_URL = /^https:\/\/app\.lanx\.example\/p\/proposals\/[A-Za-z0-9_-]{43}$/;

// TRD §9 rows 4, 5, 6, 18, 21, 23, 24, 30
describe("Send proposals", () => {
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
    ({ app, clock } = await createAuthTestApp(db, {
      imports: [
        NumberingModule,
        ActivityModule,
        ProposalsModule,
        IdempotencyCoreModule.forRoot("api"),
        OutboxCoreModule.forRoot("api"),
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
    clock.set(new Date("2026-12-08T10:05:00.000Z"));
    ownerA = await insertVerifiedUser(db, { timezone: "Africa/Lagos" });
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
  const sendProposal = (
    id: string,
    { as = tokenA, key = randomUUID() }: { as?: string; key?: string | null } = {},
  ) => {
    const req = http().post(`/proposals/${id}/send`).set(authHeader(as));
    if (key !== null) req.set("Idempotency-Key", key);
    return req.send();
  };
  const getProposal = (id: string) => http().get(`/proposals/${id}`).set(authHeader(tokenA));

  const insertDraft = (overrides = {}) =>
    insertProposal(db, ownerA.id, clientA.id, overrides).then(({ proposal }) => proposal);
  const reload = async (id: string) => {
    const [row] = await db.select().from(proposals).where(eq(proposals.id, id));
    return row;
  };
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

  it("sends a ready draft: 200, revision 1, publicUrl, snapshots without notes, activity", async () => {
    const draft = await insertDraft({ validUntilOn: "2027-01-31" });

    const res = await sendProposal(draft.id);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: draft.id,
      status: "sent",
      revision: 1,
      sentAt: clock.now().toISOString(),
      expiresAt: "2027-01-31T23:00:00.000Z",
      viewedAt: null,
      problems: [],
    });
    expect(res.body.publicUrl).toMatch(PUBLIC_URL);

    const stored = await reload(draft.id);
    expect(stored?.clientSnapshot).toEqual({
      displayName: "Acme Ltd",
      companyName: "Acme Ltd",
      firstName: "Ada",
      lastName: "Obi",
      email: clientA.email,
      phone: "+234 801 234 5678",
      address: {
        line1: "12 Marina Road",
        line2: null,
        city: "Lagos",
        region: "Lagos",
        postalCode: "101001",
        country: "NG",
      },
      taxId: "12345678-0001",
    });
    expect(stored?.senderSnapshot).toMatchObject({
      businessName: "Ada Studio",
      email: ownerA.email,
    });
    expect(stored).toMatchObject({ publicTokenRevokedAt: null });
    expect(stored?.publicTokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(await activityOf(draft.id)).toEqual([
      expect.objectContaining({ action: "proposal.sent", actor: "owner", data: { revision: 1 } }),
    ]);

    const fetched = await getProposal(draft.id);
    expect(fetched.body.publicUrl).toBe(res.body.publicUrl);
  });

  it("writes proposal.sent to the outbox on commit", async () => {
    const draft = await insertDraft();

    await sendProposal(draft.id);

    expect(await outboxMessages()).toEqual([
      {
        topic: "proposal.sent",
        key: draft.id,
        payload: { proposalId: draft.id, ownerId: ownerA.id, revision: 1 },
      },
    ]);
  });

  it("writes nothing when the transaction rolls back after the event was added", async () => {
    const draft = await insertDraft();
    const events = app.get(DomainEvents, { strict: false });
    const add = events.add.bind(events);
    vi.spyOn(events, "add").mockImplementationOnce(async (...args) => {
      await add(...args);
      throw new Error("Failure after the event was added");
    });
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);

    expect((await sendProposal(draft.id)).status).toBe(500);

    expect(await reload(draft.id)).toMatchObject({ status: "draft", revision: 0 });
    expect(await outboxMessages()).toEqual([]);
    expect(await activityOf(draft.id)).toHaveLength(0);
  });

  describe("guards", () => {
    it("refuses an unverified owner: 403 EMAIL_NOT_VERIFIED", async () => {
      const unverified = await insertUser(db);
      const client = await insertClient(db, unverified.id);
      const { proposal } = await insertProposal(db, unverified.id, client.id);

      expectProblem(
        await sendProposal(proposal.id, { as: await issueAccessToken(app, unverified.id) }),
        "EMAIL_NOT_VERIFIED",
        403,
      );
      expect(await reload(proposal.id)).toMatchObject({ status: "draft" });
    });

    // §9 row 6
    it("refuses a send without Idempotency-Key: 400 IDEMPOTENCY_KEY_REQUIRED", async () => {
      const draft = await insertDraft();

      expectProblem(await sendProposal(draft.id, { key: null }), "IDEMPOTENCY_KEY_REQUIRED", 400);
      expect(await reload(draft.id)).toMatchObject({ status: "draft" });
    });

    // §9 row 5
    it("replays the first 200 for the same key, with one event", async () => {
      const draft = await insertDraft();
      const key = randomUUID();

      const first = await sendProposal(draft.id, { key });
      const second = await sendProposal(draft.id, { key });

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(second.headers["idempotent-replayed"]).toBe("true");
      expect(second.body).toEqual(first.body);
      expect(await outboxMessages()).toHaveLength(1);
    });
  });

  describe("sendability", () => {
    it("refuses an unready draft: 422 PROPOSAL_NOT_SENDABLE with problems", async () => {
      const { proposal } = await insertProposal(
        db,
        ownerA.id,
        clientA.id,
        { billingType: "milestone", subtotal: 0, discount: 0, tax: 0, total: 0 },
        { lines: [], milestones: [] },
      );

      const res = await sendProposal(proposal.id);

      expectProblem(res, "PROPOSAL_NOT_SENDABLE", 422);
      expect(res.body.problems).toEqual(["no_line_items", "no_milestones"]);
      expect(await reload(proposal.id)).toMatchObject({ status: "draft", revision: 0 });
      expect(await outboxMessages()).toEqual([]);
    });

    // §9 row 30
    it("refuses a validUntilOn before today in the owner's timezone: valid_until_past", async () => {
      clock.set(new Date("2026-12-08T23:30:00.000Z"));
      const draft = await insertDraft({ validUntilOn: "2026-12-08" });

      const res = await sendProposal(draft.id);

      expectProblem(res, "PROPOSAL_NOT_SENDABLE", 422);
      expect(res.body.problems).toEqual(["valid_until_past"]);
    });

    // §9 row 30
    it("accepts validUntilOn = today and expires at the end of today in the owner's timezone", async () => {
      const draft = await insertDraft({ validUntilOn: "2026-12-08" });

      const res = await sendProposal(draft.id);

      expect(res.status).toBe(200);
      expect(res.body.expiresAt).toBe("2026-12-08T23:00:00.000Z");
    });

    it("stores expiresAt null when there is no validUntilOn", async () => {
      const draft = await insertDraft();

      expect((await sendProposal(draft.id)).body.expiresAt).toBeNull();
    });
  });

  // §9 row 18
  it.each(["sent", "accepted", "declined", "expired"] as const)(
    "refuses to send a %s proposal: 409 PROPOSAL_INVALID_STATE, no event",
    async (status) => {
      const now = new Date();
      const { proposal } = await insertSentProposal(db, ownerA.id, clientA.id, {
        status,
        acceptedAt: status === "accepted" ? now : null,
        acceptedByName: status === "accepted" ? "Ada" : null,
        declinedAt: status === "declined" ? now : null,
        expiredAt: status === "expired" ? now : null,
      });

      expectProblem(await sendProposal(proposal.id), "PROPOSAL_INVALID_STATE", 409);
      expect(await reload(proposal.id)).toMatchObject({ status, revision: 1 });
      expect(await outboxMessages()).toEqual([]);
    },
  );

  // §9 row 23
  it("refuses an archived client: 409 CLIENT_ARCHIVED, still a draft", async () => {
    const archived = await insertArchivedClient(db, ownerA.id);
    const { proposal } = await insertProposal(db, ownerA.id, archived.id);

    expectProblem(await sendProposal(proposal.id), "CLIENT_ARCHIVED", 409);
    expect(await reload(proposal.id)).toMatchObject({ status: "draft", clientSnapshot: null });
  });

  // §9 row 4
  it("serialises a concurrent PATCH and send: one outcome, never an edit after send", async () => {
    const draft = await insertDraft();

    const [patched, sent] = await Promise.all([
      http().patch(`/proposals/${draft.id}`).set(authHeader(tokenA)).send({ title: "Edited" }),
      sendProposal(draft.id),
    ]);

    expect(sent.status).toBe(200);
    const stored = await reload(draft.id);
    expect(stored?.status).toBe("sent");
    if (patched.status === 200) {
      expect(sent.body.title).toBe("Edited");
      expect(stored?.title).toBe("Edited");
    } else {
      expectProblem(patched, "PROPOSAL_INVALID_STATE", 409);
      expect(sent.body.title).toBe("Brand refresh");
      expect(stored?.title).toBe("Brand refresh");
    }
  });

  // §9 row 24
  it("keeps client_snapshot when the client changes after send", async () => {
    const draft = await insertDraft();
    await sendProposal(draft.id);
    const before = (await reload(draft.id))?.clientSnapshot;

    await db
      .update(clients)
      .set({ companyName: "Renamed Ltd", email: "new@acme.example" })
      .where(eq(clients.id, clientA.id));

    expect((await reload(draft.id))?.clientSnapshot).toEqual(before);
    expect(before).toMatchObject({ companyName: "Acme Ltd" });
  });

  // §9 row 21
  it("answers publicUrl null and logs the id when the ciphertext can't be revealed", async () => {
    const foreignKey = new PublicLinksService({
      ...TEST_PUBLIC_LINKS_CONFIG,
      encryptionKey: Buffer.alloc(32, 9),
    });
    const { proposal } = await insertSentProposal(db, ownerA.id, clientA.id, {
      publicTokenCiphertext: foreignKey.issue().ciphertext,
    });
    const logged = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);

    const res = await getProposal(proposal.id);

    expect(res.status).toBe(200);
    expect(res.body.publicUrl).toBeNull();
    expect(logged).toHaveBeenCalledWith(expect.any(String), { proposalId: proposal.id });
  });

  it("answers 404 NOT_FOUND for an unknown id", async () => {
    expectProblem(await sendProposal(randomUUID()), "NOT_FOUND", 404);
  });

  // §9 row 26
  it("hides A's proposal from B's send, leaving it a draft", async () => {
    const draft = await insertDraft();

    await expectOwnerIsolation(app, tokenB, draft.id, [
      {
        method: "post",
        path: (id) => `/proposals/${id}/send`,
        headers: { "Idempotency-Key": randomUUID() },
      },
    ]);

    expect(await reload(draft.id)).toEqual(draft);
    expect(await outboxMessages()).toEqual([]);
    expect(await activityOf(draft.id)).toHaveLength(0);
  });
});

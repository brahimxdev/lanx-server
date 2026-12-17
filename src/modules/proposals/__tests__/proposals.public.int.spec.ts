import { randomUUID } from "node:crypto";
import { type INestApplication, Logger } from "@nestjs/common";
import { asc, eq, sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityModule, activityEvents } from "@/core/activity/index.js";
import { IdempotencyCoreModule } from "@/core/idempotency/index.js";
import { NumberingModule } from "@/core/numbering/index.js";
import { DomainEvents, OutboxCoreModule } from "@/core/outbox/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertSentProposal } from "../../../../test/factories/proposals.js";
import { insertVerifiedUser } from "../../../../test/factories/users.js";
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
import { type NewProposalRow, proposals } from "../proposals.tables.js";

const PUBLIC_KEYS = [
  "number",
  "status",
  "title",
  "summary",
  "terms",
  "currency",
  "billingType",
  "lineItems",
  "milestones",
  "subtotal",
  "discount",
  "taxRateBps",
  "tax",
  "total",
  "validUntilOn",
  "sentAt",
  "acceptedAt",
  "acceptedByName",
  "declinedAt",
  "from",
  "to",
].sort();

// TRD §9 rows 8–12, 19, 20, 25, 31, 32
describe("Public proposal view, accept and decline", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let clock: FakeClock;
  let owner: UserRow;
  let client: ClientRow;
  let ownerToken: string;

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
    owner = await insertVerifiedUser(db);
    client = await insertClient(db, owner.id);
    ownerToken = await issueAccessToken(app, owner.id);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const http = () => request(app.getHttpServer());
  const view = (token: string) => http().get(`/public/proposals/${token}`);
  const accept = (token: string, body: object = { name: "Ada Obi", agree: true }) =>
    http()
      .post(`/public/proposals/${token}/accept`)
      .set("User-Agent", "Mozilla/5.0 Test")
      .send(body);
  const decline = (token: string, body: object = { reason: "Over budget" }) =>
    http().post(`/public/proposals/${token}/decline`).send(body);
  const ownerGet = (id: string) => http().get(`/proposals/${id}`).set(authHeader(ownerToken));
  const revise = (id: string) =>
    http().post(`/proposals/${id}/revise`).set(authHeader(ownerToken)).send();
  const send = (id: string) =>
    http()
      .post(`/proposals/${id}/send`)
      .set(authHeader(ownerToken))
      .set("Idempotency-Key", randomUUID())
      .send();

  const insertSent = (overrides: Partial<NewProposalRow> = {}) =>
    insertSentProposal(db, owner.id, client.id, overrides);

  const reload = async (id: string) => {
    const [row] = await db.select().from(proposals).where(eq(proposals.id, id));
    return row;
  };
  const activityOf = async (id: string) =>
    (
      await db
        .select()
        .from(activityEvents)
        .where(eq(activityEvents.subjectId, id))
        .orderBy(asc(activityEvents.id))
    ).map(({ action, actor }) => ({ action, actor }));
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

  describe("view", () => {
    it("answers 200 with exactly the public keys, no-store, and records the first view once", async () => {
      const { proposal, token } = await insertSent();

      const first = await view(token);
      clock.advance(60_000);
      const second = await view(token);

      expect(first.status).toBe(200);
      expect(first.headers["cache-control"]).toBe("no-store");
      expect(Object.keys(first.body).sort()).toEqual(PUBLIC_KEYS);
      expect(first.body).toMatchObject({ number: proposal.number, status: "sent" });
      expect(second.status).toBe(200);
      expect((await reload(proposal.id))?.viewedAt).toEqual(new Date("2026-12-08T10:05:00.000Z"));
      expect(await activityOf(proposal.id)).toEqual([
        { action: "proposal.viewed", actor: "client" },
      ]);
      expect(await outboxMessages()).toEqual([]);
    });

    // §9 row 25
    it("counts the owner opening their own link as the client's first view", async () => {
      const { proposal, token } = await insertSent();

      expect((await view(token).set(authHeader(ownerToken))).status).toBe(200);

      expect(await activityOf(proposal.id)).toEqual([
        { action: "proposal.viewed", actor: "client" },
      ]);
    });

    // §9 row 19
    it.each([
      ["malformed", "not-a-token"],
      ["unknown", "A".repeat(43)],
    ])("answers 404 NOT_FOUND for a %s token on every route", async (_, token) => {
      expectProblem(await view(token), "NOT_FOUND", 404);
      expectProblem(await accept(token), "NOT_FOUND", 404);
      expectProblem(await decline(token), "NOT_FOUND", 404);
    });

    it("answers 410 PUBLIC_LINK_INACTIVE for a sent proposal past expires_at, leaving it unviewed", async () => {
      const { proposal, token } = await insertSent({ expiresAt: clock.now() });

      expectProblem(await view(token), "PUBLIC_LINK_INACTIVE", 410);
      expect(await reload(proposal.id)).toMatchObject({ status: "sent", viewedAt: null });
    });

    it("answers 410 for an expired proposal", async () => {
      const { token } = await insertSent({ status: "expired", expiredAt: clock.now() });

      expectProblem(await view(token), "PUBLIC_LINK_INACTIVE", 410);
    });

    it("keeps accepted and declined proposals viewable past expires_at", async () => {
      const past = new Date(clock.now().getTime() - 1);
      const accepted = await insertSent({
        status: "accepted",
        expiresAt: past,
        acceptedAt: past,
        acceptedByName: "Ada",
      });
      const declined = await insertSent({ status: "declined", expiresAt: past, declinedAt: past });

      expect((await view(accepted.token)).body).toMatchObject({ status: "accepted" });
      expect((await view(declined.token)).body).toMatchObject({ status: "declined" });
    });
  });

  describe("accept", () => {
    // §9 row 8
    it("accepts once with evidence and one event; a repeat answers 200 with nothing new", async () => {
      const { proposal, token } = await insertSent();

      const res = await accept(token);
      const repeat = await accept(token);

      expect(res.status).toBe(200);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(res.body).toMatchObject({
        status: "accepted",
        acceptedByName: "Ada Obi",
        acceptedAt: "2026-12-08T10:05:00.000Z",
      });
      expect(Object.keys(res.body).sort()).toEqual(PUBLIC_KEYS);
      expect(repeat.status).toBe(200);
      expect(repeat.body).toEqual(res.body);
      const stored = await reload(proposal.id);
      expect(stored).toMatchObject({ status: "accepted", acceptedUserAgent: "Mozilla/5.0 Test" });
      expect(stored?.acceptedIp).toMatch(/^(127\.0\.0\.1|::1)$/);
      expect(await outboxMessages()).toEqual([
        {
          topic: "proposal.accepted",
          key: proposal.id,
          payload: { proposalId: proposal.id, ownerId: owner.id, revision: 1 },
        },
      ]);
      expect(await activityOf(proposal.id)).toEqual([
        { action: "proposal.accepted", actor: "client" },
      ]);
    });

    it("stores only the first 512 characters of the user agent", async () => {
      const { proposal, token } = await insertSent();

      await http()
        .post(`/public/proposals/${token}/accept`)
        .set("User-Agent", "x".repeat(600))
        .send({ name: "Ada", agree: true });

      expect((await reload(proposal.id))?.acceptedUserAgent).toBe("x".repeat(512));
    });

    // §9 row 8
    it("lets two concurrent accepts both answer 200 with one acceptance and one event", async () => {
      const { proposal, token } = await insertSent();

      const results = await Promise.all([accept(token), accept(token)]);

      expect(results.map((res) => res.status)).toEqual([200, 200]);
      expect(results.map((res) => res.body.status)).toEqual(["accepted", "accepted"]);
      expect(await outboxMessages()).toHaveLength(1);
      expect(await activityOf(proposal.id)).toHaveLength(1);
    });

    // §9 row 9
    it("refuses revise after accept with 409, and accept after revise with 410", async () => {
      const first = await insertSent();
      await accept(first.token);
      expectProblem(await revise(first.proposal.id), "PROPOSAL_INVALID_STATE", 409);

      const second = await insertSent();
      await revise(second.proposal.id);
      expectProblem(await accept(second.token), "PUBLIC_LINK_INACTIVE", 410);
      expect(await reload(second.proposal.id)).toMatchObject({ status: "draft", acceptedAt: null });
    });

    // §9 row 10
    it("refuses accept after decline, and decline after accept, with 409", async () => {
      const declined = await insertSent();
      await decline(declined.token);
      expectProblem(await accept(declined.token), "PROPOSAL_INVALID_STATE", 409);

      const accepted = await insertSent();
      await accept(accepted.token);
      expectProblem(await decline(accepted.token), "PROPOSAL_INVALID_STATE", 409);

      expect((await reload(declined.proposal.id))?.status).toBe("declined");
      expect((await reload(accepted.proposal.id))?.status).toBe("accepted");
      expect((await outboxMessages()).map((m) => m.topic).sort()).toEqual([
        "proposal.accepted",
        "proposal.declined",
      ]);
    });

    // §9 rows 11, 12
    it("refuses accept at expires_at with 410, leaving the status for the job", async () => {
      const { proposal, token } = await insertSent({ expiresAt: clock.now() });

      expectProblem(await accept(token), "PUBLIC_LINK_INACTIVE", 410);
      expectProblem(await decline(token), "PUBLIC_LINK_INACTIVE", 410);
      expect((await reload(proposal.id))?.status).toBe("sent");
      expect(await outboxMessages()).toEqual([]);
    });

    it("accepts 1 ms before expires_at", async () => {
      const { token } = await insertSent({ expiresAt: new Date(clock.now().getTime() + 1) });

      expect((await accept(token)).body).toMatchObject({ status: "accepted" });
    });

    // §9 row 31
    it.each([
      ["agree: false", { name: "Ada", agree: false }],
      ["an empty name", { name: "  ", agree: true }],
      ["no agree", { name: "Ada" }],
      ["an unknown field", { name: "Ada", agree: true, extra: 1 }],
    ])("answers 422 VALIDATION_FAILED for %s", async (_, body) => {
      const { proposal, token } = await insertSent();

      expectProblem(await accept(token, body), "VALIDATION_FAILED", 422);
      expect((await reload(proposal.id))?.status).toBe("sent");
    });

    // §9 row 32
    it("answers the 11th action on one token in a minute with 429 and Retry-After", async () => {
      const { token } = await insertSent();

      for (let i = 0; i < 10; i++) expect((await accept(token)).status).toBe(200);
      const blocked = await accept(token);

      expectProblem(blocked, "TOO_MANY_REQUESTS", 429);
      expect(blocked.headers["retry-after"]).toBeDefined();
    });
  });

  describe("decline", () => {
    it("declines with a reason the owner sees and the public DTO doesn't; a repeat is 200", async () => {
      const { proposal, token } = await insertSent();

      const res = await decline(token);
      const repeat = await decline(token, {});

      expect(res.status).toBe(200);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(res.body).toMatchObject({
        status: "declined",
        declinedAt: "2026-12-08T10:05:00.000Z",
      });
      expect(res.body).not.toHaveProperty("declineReason");
      expect(JSON.stringify(res.body)).not.toContain("Over budget");
      expect(repeat.status).toBe(200);
      expect((await ownerGet(proposal.id)).body).toMatchObject({
        status: "declined",
        declineReason: "Over budget",
      });
      expect(await outboxMessages()).toEqual([
        {
          topic: "proposal.declined",
          key: proposal.id,
          payload: { proposalId: proposal.id, ownerId: owner.id, revision: 1 },
        },
      ]);
      expect(await activityOf(proposal.id)).toEqual([
        { action: "proposal.declined", actor: "client" },
      ]);
    });

    it("stores no reason when none or an empty one is given", async () => {
      const { proposal, token } = await insertSent();

      expect((await decline(token, { reason: "" })).status).toBe(200);

      expect(await reload(proposal.id)).toMatchObject({ status: "declined", declineReason: null });
    });
  });

  // §9 row 20
  it("answers 410 for a revoked link and 404 for the old link after a resend", async () => {
    const { proposal, token } = await insertSent();
    await revise(proposal.id);
    expectProblem(await view(token), "PUBLIC_LINK_INACTIVE", 410);
    expectProblem(await accept(token), "PUBLIC_LINK_INACTIVE", 410);

    expect((await send(proposal.id)).status).toBe(200);
    expectProblem(await view(token), "NOT_FOUND", 404);
  });

  describe("events on commit only", () => {
    it.each([
      ["accept", (token: string) => accept(token)],
      ["decline", (token: string) => decline(token)],
    ] as const)(
      "%s writes nothing when the transaction rolls back after the event",
      async (_, act) => {
        const { proposal, token } = await insertSent();
        const events = app.get(DomainEvents, { strict: false });
        const add = events.add.bind(events);
        vi.spyOn(events, "add").mockImplementationOnce(async (...args) => {
          await add(...args);
          throw new Error("Failure after the event was added");
        });
        vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);

        expect((await act(token)).status).toBe(500);

        expect(await reload(proposal.id)).toEqual(proposal);
        expect(await outboxMessages()).toEqual([]);
        expect(await activityOf(proposal.id)).toEqual([]);
      },
    );
  });
});

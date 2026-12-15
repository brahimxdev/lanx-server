import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { asc, eq, sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ActivityModule, activityEvents } from "@/core/activity/index.js";
import { IdempotencyCoreModule } from "@/core/idempotency/index.js";
import { NumberingModule } from "@/core/numbering/index.js";
import { OutboxCoreModule } from "@/core/outbox/index.js";
import { type ClientRow, clients } from "@/modules/clients/clients.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
import { insertArchivedClient, insertClient } from "../../../../test/factories/clients.js";
import { insertProposal, insertSentProposal } from "../../../../test/factories/proposals.js";
import { insertVerifiedUser } from "../../../../test/factories/users.js";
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

// TRD §9 rows 18, 20, 23
describe("Revise proposals", () => {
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
    ownerA = await insertVerifiedUser(db);
    ownerB = await insertVerifiedUser(db);
    clientA = await insertClient(db, ownerA.id);
    tokenA = await issueAccessToken(app, ownerA.id);
    tokenB = await issueAccessToken(app, ownerB.id);
  });

  const http = () => request(app.getHttpServer());
  const revise = (id: string, as = tokenA) =>
    http().post(`/proposals/${id}/revise`).set(authHeader(as)).send();
  const send = (id: string) =>
    http()
      .post(`/proposals/${id}/send`)
      .set(authHeader(tokenA))
      .set("Idempotency-Key", randomUUID())
      .send();

  const reload = async (id: string) => {
    const [row] = await db.select().from(proposals).where(eq(proposals.id, id));
    return row;
  };
  const actionsOf = async (id: string) =>
    (
      await db
        .select()
        .from(activityEvents)
        .where(eq(activityEvents.subjectId, id))
        .orderBy(asc(activityEvents.id))
    ).map((event) => event.action);
  const outboxTopics = async () => {
    const { rows } = await db.execute<{ topic: string }>(
      sql`select topic from nest_outbox.messages order by seq`,
    );
    return rows.map((row) => row.topic);
  };

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  const insertInState = (status: "sent" | "accepted" | "declined" | "expired") => {
    const now = new Date();
    return insertSentProposal(db, ownerA.id, clientA.id, {
      status,
      viewedAt: now,
      expiresAt: new Date("2027-01-31T23:00:00.000Z"),
      validUntilOn: "2027-01-31",
      acceptedAt: status === "accepted" ? now : null,
      acceptedByName: status === "accepted" ? "Ada" : null,
      declinedAt: status === "declined" ? now : null,
      declineReason: status === "declined" ? "Too expensive" : null,
      expiredAt: status === "expired" ? now : null,
    });
  };

  it.each(["sent", "declined", "expired"] as const)(
    "takes a %s proposal back to draft and revokes its link, keeping the hash",
    async (status) => {
      const { proposal } = await insertInState(status);

      const res = await revise(proposal.id);

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        status: "draft",
        revision: 1,
        publicUrl: null,
        viewedAt: null,
        declinedAt: null,
        declineReason: null,
        expiredAt: null,
        expiresAt: null,
        validUntilOn: "2027-01-31",
      });
      expect(await reload(proposal.id)).toMatchObject({
        status: "draft",
        publicTokenRevokedAt: clock.now(),
        publicTokenHash: proposal.publicTokenHash,
      });
      expect(await actionsOf(proposal.id)).toEqual(["proposal.revised"]);
      expect(await outboxTopics()).toEqual([]);
    },
  );

  it("answers 200 unchanged when revising a draft, recording nothing", async () => {
    const { proposal } = await insertProposal(db, ownerA.id, clientA.id);

    const res = await revise(proposal.id);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "draft", revision: 0, publicUrl: null });
    expect(await reload(proposal.id)).toEqual(proposal);
    expect(await actionsOf(proposal.id)).toEqual([]);
  });

  // §9 row 18
  it("refuses an accepted proposal: 409 PROPOSAL_INVALID_STATE, unchanged", async () => {
    const { proposal } = await insertInState("accepted");

    expectProblem(await revise(proposal.id), "PROPOSAL_INVALID_STATE", 409);
    expect(await reload(proposal.id)).toEqual(proposal);
  });

  // §9 row 20 (owner side; the link answers land with 04-08)
  it("resends after revise: revision 2, a new link, fresh snapshots", async () => {
    const { proposal } = await insertProposal(db, ownerA.id, clientA.id);
    const first = await send(proposal.id);
    const firstHash = (await reload(proposal.id))?.publicTokenHash;
    await revise(proposal.id);
    await db.update(clients).set({ companyName: "Renamed Ltd" }).where(eq(clients.id, clientA.id));

    const second = await send(proposal.id);

    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({ status: "sent", revision: 2 });
    expect(second.body.publicUrl).not.toBe(first.body.publicUrl);
    const stored = await reload(proposal.id);
    expect(stored?.publicTokenHash).not.toBe(firstHash);
    expect(stored?.publicTokenRevokedAt).toBeNull();
    expect(stored?.clientSnapshot).toMatchObject({ companyName: "Renamed Ltd" });
    expect(await actionsOf(proposal.id)).toEqual([
      "proposal.sent",
      "proposal.revised",
      "proposal.sent",
    ]);
    expect(await outboxTopics()).toEqual(["proposal.sent", "proposal.sent"]);
  });

  // §9 row 23
  it("revises with an archived client, but refuses the resend: 409 CLIENT_ARCHIVED", async () => {
    const archived = await insertArchivedClient(db, ownerA.id);
    const { proposal } = await insertSentProposal(db, ownerA.id, archived.id);

    expect((await revise(proposal.id)).status).toBe(200);
    expectProblem(await send(proposal.id), "CLIENT_ARCHIVED", 409);
    expect(await reload(proposal.id)).toMatchObject({ status: "draft", revision: 1 });
  });

  it("answers 404 NOT_FOUND for an unknown id", async () => {
    expectProblem(await revise(randomUUID()), "NOT_FOUND", 404);
  });

  // §9 row 26
  it("hides A's proposal from B's revise, leaving it sent", async () => {
    const { proposal } = await insertInState("sent");

    await expectOwnerIsolation(app, tokenB, proposal.id, [
      { method: "post", path: (id) => `/proposals/${id}/revise` },
    ]);

    expect(await reload(proposal.id)).toEqual(proposal);
    expect(await actionsOf(proposal.id)).toEqual([]);
  });
});

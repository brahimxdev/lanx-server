import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { eq, sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ActivityModule, activityEvents } from "@/core/activity/index.js";
import { IdempotencyCoreModule } from "@/core/idempotency/index.js";
import { NumberingModule } from "@/core/numbering/index.js";
import { OutboxCoreModule } from "@/core/outbox/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertProposal, insertSentProposal } from "../../../../test/factories/proposals.js";
import { insertBusinessProfile, insertVerifiedUser } from "../../../../test/factories/users.js";
import { createAuthTestApp } from "../../../../test/helpers/auth-app.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import { expectOwnerIsolation, type OwnedRoute } from "../../../../test/helpers/ownership.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";
import { ProposalsModule } from "../proposals.module.js";
import type { ListProposalsResponse } from "../proposals.schemas.js";
import { proposalLineItems, proposalMilestones, proposals } from "../proposals.tables.js";

const PROPOSAL_ROUTES: readonly OwnedRoute[] = [
  { method: "get", path: (id) => `/proposals/${id}` },
  { method: "get", path: (id) => `/proposals/${id}/activity` },
  { method: "patch", path: (id) => `/proposals/${id}`, body: { title: "Hijacked", discount: 0 } },
  {
    method: "post",
    path: (id) => `/proposals/${id}/send`,
    headers: { "Idempotency-Key": randomUUID() },
  },
  { method: "post", path: (id) => `/proposals/${id}/revise` },
  { method: "delete", path: (id) => `/proposals/${id}` },
];

// TRD §9 rows 26, 27
describe("Proposal ownership isolation", () => {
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
    await insertBusinessProfile(db, ownerA.id);
    await insertBusinessProfile(db, ownerB.id);
    clientA = await insertClient(db, ownerA.id);
    tokenA = await issueAccessToken(app, ownerA.id);
    tokenB = await issueAccessToken(app, ownerB.id);
  });

  const reload = async (id: string) => {
    const [proposal] = await db.select().from(proposals).where(eq(proposals.id, id));
    const lines = await db
      .select()
      .from(proposalLineItems)
      .where(eq(proposalLineItems.proposalId, id))
      .orderBy(proposalLineItems.position);
    const milestones = await db
      .select()
      .from(proposalMilestones)
      .where(eq(proposalMilestones.proposalId, id))
      .orderBy(proposalMilestones.position);
    return { proposal, lines, milestones };
  };
  const outboxCount = async () => {
    const { rows } = await db.execute<{ count: number }>(
      sql`select count(*)::int as count from nest_outbox.messages`,
    );
    return rows[0]?.count;
  };

  // §9 row 26
  describe("`:id` routes", () => {
    it.each([
      ["draft", () => insertProposal(db, ownerA.id, clientA.id)],
      ["sent", () => insertSentProposal(db, ownerA.id, clientA.id)],
      [
        "accepted",
        () =>
          insertSentProposal(db, ownerA.id, clientA.id, {
            status: "accepted",
            acceptedAt: new Date(),
            acceptedByName: "Ada Obi",
          }),
      ],
    ] as const)(
      "answers 404 NOT_FOUND to B on every route for A's %s proposal, and leaves it unchanged",
      async (_status, insert) => {
        const inserted = await insert();
        const before = await reload(inserted.proposal.id);

        await expectOwnerIsolation(app, tokenB, inserted.proposal.id, PROPOSAL_ROUTES);

        expect(await reload(inserted.proposal.id)).toEqual(before);
        expect(await outboxCount()).toBe(0);
        expect(
          await db.$count(activityEvents, eq(activityEvents.subjectId, inserted.proposal.id)),
        ).toBe(0);
      },
    );

    it("fails when a route answers anything but 404 (the owner's own token gets 200)", async () => {
      const { proposal } = await insertProposal(db, ownerA.id, clientA.id);

      await expect(expectOwnerIsolation(app, tokenA, proposal.id, PROPOSAL_ROUTES)).rejects.toThrow(
        /GET \/proposals\/.+ status/,
      );
    });
  });

  // §9 row 27
  describe("list and search", () => {
    const listAs = async (token: string, query: Record<string, string> = {}) => {
      const res = await request(app.getHttpServer())
        .get("/proposals")
        .query(query)
        .set(authHeader(token));
      expect(res.status).toBe(200);
      return res.body as ListProposalsResponse;
    };

    it.each([
      ["without filters", () => ({})],
      ["with status = sent", () => ({ status: "sent" })],
      ["with q = A's title", () => ({ q: "Ownership Probe" })],
      ["with q = A's number", () => ({ q: "PRO-9001" })],
      ["with clientId = A's client", () => ({ clientId: clientA.id })],
    ] as const)("returns none of A's proposals to B %s", async (filter, query) => {
      const aProposals = [
        (
          await insertProposal(db, ownerA.id, clientA.id, {
            title: "Ownership Probe",
            number: "PRO-9001",
          })
        ).proposal,
        (await insertSentProposal(db, ownerA.id, clientA.id, { title: "Ownership Probe" }))
          .proposal,
      ];
      const clientB = await insertClient(db, ownerB.id);
      const { proposal: bProposal } = await insertSentProposal(db, ownerB.id, clientB.id, {
        title: "B's Own",
      });

      const asB = await listAs(tokenB, query());
      const asA = await listAs(tokenA, query());

      const aIds = aProposals.map((p) => p.id);
      expect(asB.data.some((p) => aIds.includes(p.id))).toBe(false);
      expect(asB.nextCursor).toBeNull();
      if (filter === "without filters" || filter === "with status = sent") {
        expect(asB.data.map((p) => p.id)).toEqual([bProposal.id]);
      }
      expect(asA.data.some((p) => aIds.includes(p.id))).toBe(true);
    });
  });
});

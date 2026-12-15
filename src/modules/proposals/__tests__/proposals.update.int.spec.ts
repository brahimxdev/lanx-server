import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { asc, eq } from "drizzle-orm";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ActivityModule, activityEvents } from "@/core/activity/index.js";
import { NumberingModule } from "@/core/numbering/index.js";
import { OutboxCoreModule } from "@/core/outbox/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertArchivedClient, insertClient } from "../../../../test/factories/clients.js";
import { insertProposal, insertSentProposal } from "../../../../test/factories/proposals.js";
import { insertUser } from "../../../../test/factories/users.js";
import { createAuthTestApp } from "../../../../test/helpers/auth-app.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import { expectOwnerIsolation } from "../../../../test/helpers/ownership.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { ProposalsModule } from "../proposals.module.js";
import { ProposalsService } from "../proposals.service.js";
import { proposalLineItems, proposalMilestones, proposals } from "../proposals.tables.js";

// TRD §9 rows 1, 2, 3, 18, 26, 29
describe("Update proposals", () => {
  let db: TestDatabase;
  let app: INestApplication<App>;
  let ownerA: UserRow;
  let ownerB: UserRow;
  let clientA: ClientRow;
  let tokenA: string;
  let tokenB: string;

  beforeAll(async () => {
    db = connectTestDatabase();
    ({ app } = await createAuthTestApp(db, {
      imports: [NumberingModule, ActivityModule, ProposalsModule, OutboxCoreModule.forRoot("api")],
    }));
  });

  afterAll(async () => {
    await app.close();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    ownerA = await insertUser(db);
    ownerB = await insertUser(db);
    clientA = await insertClient(db, ownerA.id);
    tokenA = await issueAccessToken(app, ownerA.id);
    tokenB = await issueAccessToken(app, ownerB.id);
  });

  const http = () => request(app.getHttpServer());
  const patchProposal = (id: string, body: object, as = tokenA) =>
    http().patch(`/proposals/${id}`).set(authHeader(as)).send(body);

  // Factory draft: lines 150000 + 50000, discount 10000, one milestone of 190000.
  const insertDraft = () => insertProposal(db, ownerA.id, clientA.id);

  const reload = async (id: string) => {
    const [proposal] = await db.select().from(proposals).where(eq(proposals.id, id));
    const lines = await db
      .select()
      .from(proposalLineItems)
      .where(eq(proposalLineItems.proposalId, id))
      .orderBy(asc(proposalLineItems.position));
    const milestones = await db
      .select()
      .from(proposalMilestones)
      .where(eq(proposalMilestones.proposalId, id))
      .orderBy(asc(proposalMilestones.position));
    return { proposal, lines, milestones };
  };
  const activityOf = (id: string) =>
    db.select().from(activityEvents).where(eq(activityEvents.subjectId, id));

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  it("updates scalar fields, keeps lines and milestones, and records proposal.updated", async () => {
    const { proposal, lines, milestones } = await insertDraft();

    const res = await patchProposal(proposal.id, {
      title: "Brand refresh v2",
      summary: "",
      currency: "EUR",
      billingType: "milestone",
      validUntilOn: "2027-02-01",
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      title: "Brand refresh v2",
      summary: null,
      terms: "50% upfront.",
      currency: "EUR",
      billingType: "milestone",
      validUntilOn: "2027-02-01",
      subtotal: 200000,
      total: 204250,
      problems: [],
    });
    expect(res.body.lineItems.map((line: { id: string }) => line.id)).toEqual(
      lines.map((line) => line.id),
    );
    expect(res.body.milestones.map((m: { id: string }) => m.id)).toEqual(
      milestones.map((m) => m.id),
    );
    expect(await activityOf(proposal.id)).toEqual([
      expect.objectContaining({ action: "proposal.updated", actor: "owner", ownerId: ownerA.id }),
    ]);
  });

  // §9 row 29
  it("replaces lineItems, keeps the milestones, recomputes totals and shows schedule_mismatch", async () => {
    const { proposal, milestones } = await insertDraft();

    const res = await patchProposal(proposal.id, {
      lineItems: [{ description: "Website", quantity: 2.5, unitAmount: 100000 }],
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      lineItems: [{ description: "Website", quantity: 2.5, unitAmount: 100000, amount: 250000 }],
      subtotal: 250000,
      discount: 10000,
      tax: 18000,
      total: 258000,
      scheduleTarget: 240000,
      scheduleTotal: 190000,
      problems: ["schedule_mismatch"],
    });
    const stored = await reload(proposal.id);
    expect(stored.proposal).toMatchObject({ subtotal: 250000, tax: 18000, total: 258000 });
    expect(stored.lines).toHaveLength(1);
    expect(stored.milestones.map((m) => m.id)).toEqual(milestones.map((m) => m.id));
  });

  it("replaces milestones in array order and clears them with []", async () => {
    const { proposal } = await insertDraft();

    const replaced = await patchProposal(proposal.id, {
      billingType: "milestone",
      milestones: [
        { title: "Deposit", amount: 90000, dueOn: "2027-01-05", invoiceTrigger: "on_due_date" },
        { title: "Delivery", amount: 100000 },
      ],
    });
    expect(replaced.status).toBe(200);
    expect(replaced.body.milestones.map((m: { title: string }) => m.title)).toEqual([
      "Deposit",
      "Delivery",
    ]);
    expect(replaced.body.problems).toEqual([]);

    const cleared = await patchProposal(proposal.id, { milestones: [] });
    expect(cleared.body).toMatchObject({
      milestones: [],
      problems: ["no_milestones", "schedule_mismatch"],
    });
    expect((await reload(proposal.id)).milestones).toHaveLength(0);
  });

  it("recomputes tax and total when only the discount or tax rate changes", async () => {
    const { proposal } = await insertDraft();

    const res = await patchProposal(proposal.id, { discount: 0, taxRateBps: 1000 });

    expect(res.body).toMatchObject({ subtotal: 200000, tax: 20000, total: 220000 });
    expect(res.body.problems).toEqual(["schedule_mismatch"]);
  });

  it("recomputes totals from the stored lines, never trusting stored totals", async () => {
    const { proposal } = await insertProposal(db, ownerA.id, clientA.id, {
      subtotal: 999999,
      tax: 0,
      total: 989999,
    });

    const res = await patchProposal(proposal.id, { title: "Fixed" });

    expect(res.body).toMatchObject({ subtotal: 200000, tax: 14250, total: 204250 });
  });

  describe("changing the client", () => {
    it("moves to another active client and records activity, totals unchanged", async () => {
      const { proposal } = await insertDraft();
      const other = await insertClient(db, ownerA.id);

      const res = await patchProposal(proposal.id, { clientId: other.id });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ clientId: other.id, subtotal: 200000, total: 204250 });
      expect(await activityOf(proposal.id)).toHaveLength(1);
    });

    it("refuses an archived client: 409 CLIENT_ARCHIVED, row unchanged", async () => {
      const { proposal } = await insertDraft();
      const archived = await insertArchivedClient(db, ownerA.id);

      expectProblem(
        await patchProposal(proposal.id, { clientId: archived.id }),
        "CLIENT_ARCHIVED",
        409,
      );
      expect((await reload(proposal.id)).proposal?.clientId).toBe(clientA.id);
    });

    it("doesn't re-check the current client when the same clientId is sent", async () => {
      const archived = await insertArchivedClient(db, ownerA.id);
      const { proposal } = await insertProposal(db, ownerA.id, archived.id);

      const res = await patchProposal(proposal.id, { clientId: archived.id, title: "Same" });

      expect(res.status).toBe(200);
    });

    // §9 row 26
    it("answers 404 NOT_FOUND for another owner's client", async () => {
      const { proposal } = await insertDraft();
      const foreign = await insertClient(db, ownerB.id);

      expectProblem(await patchProposal(proposal.id, { clientId: foreign.id }), "NOT_FOUND", 404);
      expect((await reload(proposal.id)).proposal?.clientId).toBe(clientA.id);
    });
  });

  // §9 row 1
  it.each([
    ["an empty body", {}],
    ["an unknown field", { status: "sent" }],
    ["a null title", { title: null }],
    ["a null currency", { currency: null }],
    [
      "a 4-decimal quantity",
      { lineItems: [{ description: "x", quantity: 0.0001, unitAmount: 1 }] },
    ],
  ])("refuses %s: 422 VALIDATION_FAILED", async (_label, body) => {
    const { proposal } = await insertDraft();

    expectProblem(await patchProposal(proposal.id, body), "VALIDATION_FAILED", 422);
    expect((await reload(proposal.id)).proposal?.updatedAt).toEqual(proposal.updatedAt);
  });

  // §9 row 2
  it.each([
    ["a discount over the stored subtotal", { discount: 200001 }, "discount"],
    [
      "new lines below the stored discount",
      { lineItems: [{ description: "x", quantity: 1, unitAmount: 9999 }] },
      "discount",
    ],
    [
      "on_due_date without dueOn",
      { milestones: [{ title: "x", amount: 1, invoiceTrigger: "on_due_date" }] },
      "milestones.0.dueOn",
    ],
  ])("refuses %s: 422 at %j, nothing changed", async (_label, body, path) => {
    const { proposal, lines } = await insertDraft();

    const res = await patchProposal(proposal.id, body);

    expectProblem(res, "VALIDATION_FAILED", 422);
    expect(res.body.errors).toEqual([expect.objectContaining({ path })]);
    const stored = await reload(proposal.id);
    expect(stored.proposal).toMatchObject({ discount: 10000, subtotal: 200000 });
    expect(stored.lines.map((line) => line.id)).toEqual(lines.map((line) => line.id));
    expect(await activityOf(proposal.id)).toHaveLength(0);
  });

  // §9 row 3
  it("rolls everything back when the database rejects a write the schema would have caught", async () => {
    const { proposal, lines, milestones } = await insertDraft();
    const service = app.get(ProposalsService);

    await expect(
      service.update(ownerA.id, proposal.id, {
        title: "Changed",
        lineItems: [{ description: "Website", quantity: 1, unitAmount: 1000 }],
        milestones: [{ title: "", amount: 1, invoiceTrigger: "on_completion" }],
        discount: 0,
      }),
    ).rejects.toThrow();

    const stored = await reload(proposal.id);
    expect(stored.proposal).toMatchObject({ title: "Brand refresh", subtotal: 200000 });
    expect(stored.lines.map((line) => line.id)).toEqual(lines.map((line) => line.id));
    expect(stored.milestones.map((m) => m.id)).toEqual(milestones.map((m) => m.id));
    expect(await activityOf(proposal.id)).toHaveLength(0);
  });

  // §9 row 18
  it.each(["sent", "accepted", "declined", "expired"] as const)(
    "refuses to edit a %s proposal: 409 PROPOSAL_INVALID_STATE, row unchanged",
    async (status) => {
      const now = new Date();
      const { proposal } = await insertSentProposal(db, ownerA.id, clientA.id, {
        status,
        acceptedAt: status === "accepted" ? now : null,
        acceptedByName: status === "accepted" ? "Ada" : null,
        declinedAt: status === "declined" ? now : null,
        expiredAt: status === "expired" ? now : null,
      });

      expectProblem(
        await patchProposal(proposal.id, { title: "Changed" }),
        "PROPOSAL_INVALID_STATE",
        409,
      );
      expect((await reload(proposal.id)).proposal).toMatchObject({
        title: "Brand refresh",
        status,
      });
    },
  );

  it("edits a revised draft (revision > 0)", async () => {
    const { proposal } = await insertProposal(db, ownerA.id, clientA.id, { revision: 1 });

    expect((await patchProposal(proposal.id, { title: "Changed" })).status).toBe(200);
  });

  it("answers 404 NOT_FOUND for an unknown id", async () => {
    expectProblem(await patchProposal(randomUUID(), { title: "x" }), "NOT_FOUND", 404);
  });

  // §9 row 26
  it("hides A's proposal from B on GET, PATCH and DELETE, leaving it unchanged", async () => {
    const { proposal, lines, milestones } = await insertDraft();

    await expectOwnerIsolation(app, tokenB, proposal.id, [
      { method: "get", path: (id) => `/proposals/${id}` },
      {
        method: "patch",
        path: (id) => `/proposals/${id}`,
        body: { title: "Hijacked", discount: 0 },
      },
      { method: "delete", path: (id) => `/proposals/${id}` },
    ]);

    const stored = await reload(proposal.id);
    expect(stored.proposal).toEqual(proposal);
    expect(stored.lines).toEqual(lines);
    expect(stored.milestones).toEqual(milestones);
    expect(await activityOf(proposal.id)).toHaveLength(0);
  });
});

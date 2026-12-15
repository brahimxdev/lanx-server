import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { eq } from "drizzle-orm";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ActivityModule, activityEvents } from "@/core/activity/index.js";
import { NumberingModule } from "@/core/numbering/index.js";
import { OutboxCoreModule } from "@/core/outbox/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertProposal, insertSentProposal } from "../../../../test/factories/proposals.js";
import { insertUser } from "../../../../test/factories/users.js";
import { createAuthTestApp } from "../../../../test/helpers/auth-app.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { ProposalsModule } from "../proposals.module.js";
import { proposalLineItems, proposalMilestones, proposals } from "../proposals.tables.js";

// TRD §9 rows 18, 26, 28
describe("Delete proposals", () => {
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
  const createProposal = (body: object = {}) =>
    http()
      .post("/proposals")
      .set(authHeader(tokenA))
      .send({
        clientId: clientA.id,
        title: "Brand refresh",
        currency: "USD",
        lineItems: [{ description: "Logo", quantity: 1, unitAmount: 1000 }],
        milestones: [{ title: "All", amount: 1000 }],
        ...body,
      });
  const deleteProposal = (id: string, as = tokenA) =>
    http().delete(`/proposals/${id}`).set(authHeader(as));

  const proposalExists = async (id: string) =>
    (await db.select().from(proposals).where(eq(proposals.id, id))).length > 0;
  const countChildren = async (id: string) => ({
    lines: (await db.select().from(proposalLineItems).where(eq(proposalLineItems.proposalId, id)))
      .length,
    milestones: (
      await db.select().from(proposalMilestones).where(eq(proposalMilestones.proposalId, id))
    ).length,
    activity: (await db.select().from(activityEvents).where(eq(activityEvents.subjectId, id)))
      .length,
  });

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  it("deletes a never-sent draft with its lines, milestones and activity: 204", async () => {
    const created = await createProposal();
    await http()
      .patch(`/proposals/${created.body.id}`)
      .set(authHeader(tokenA))
      .send({ title: "Edited" });
    expect(await countChildren(created.body.id)).toEqual({ lines: 1, milestones: 1, activity: 2 });

    const res = await deleteProposal(created.body.id);

    expect(res.status).toBe(204);
    expect(res.text).toBe("");
    expect(await proposalExists(created.body.id)).toBe(false);
    expect(await countChildren(created.body.id)).toEqual({ lines: 0, milestones: 0, activity: 0 });
    expectProblem(
      await http().get(`/proposals/${created.body.id}`).set(authHeader(tokenA)),
      "NOT_FOUND",
      404,
    );
  });

  it("leaves the owner's other proposals and their activity alone", async () => {
    const kept = await createProposal({ title: "Kept" });
    const removed = await createProposal({ title: "Removed" });

    await deleteProposal(removed.body.id);

    expect(await proposalExists(kept.body.id)).toBe(true);
    expect(await countChildren(kept.body.id)).toEqual({ lines: 1, milestones: 1, activity: 1 });
  });

  // §9 row 28
  it("never reuses the number of a deleted draft", async () => {
    const first = await createProposal();
    expect(first.body.number).toBe("PRO-0001");
    expect((await deleteProposal(first.body.id)).status).toBe(204);

    const next = await createProposal();

    expect(next.body.number).toBe("PRO-0002");
  });

  // §9 row 18
  it("refuses a sent proposal: 409 PROPOSAL_INVALID_STATE, nothing deleted", async () => {
    const { proposal } = await insertSentProposal(db, ownerA.id, clientA.id);

    expectProblem(await deleteProposal(proposal.id), "PROPOSAL_INVALID_STATE", 409);
    expect(await proposalExists(proposal.id)).toBe(true);
    expect(await countChildren(proposal.id)).toMatchObject({ lines: 2, milestones: 1 });
  });

  it("refuses a revised draft (revision > 0): 409 PROPOSAL_INVALID_STATE", async () => {
    const { proposal } = await insertProposal(db, ownerA.id, clientA.id, { revision: 1 });

    const res = await deleteProposal(proposal.id);

    expectProblem(res, "PROPOSAL_INVALID_STATE", 409);
    expect(res.body.detail).toBe("A proposal that was sent before can't be deleted.");
    expect(await proposalExists(proposal.id)).toBe(true);
  });

  it("answers 404 NOT_FOUND for an unknown id", async () => {
    expectProblem(await deleteProposal(randomUUID()), "NOT_FOUND", 404);
  });

  it("answers 422 VALIDATION_FAILED for a malformed id", async () => {
    expectProblem(await deleteProposal("not-a-uuid"), "VALIDATION_FAILED", 422);
  });

  // §9 row 26
  it("answers 404 NOT_FOUND for another owner's proposal and keeps it", async () => {
    const created = await createProposal();

    expectProblem(await deleteProposal(created.body.id, tokenB), "NOT_FOUND", 404);
    expect(await proposalExists(created.body.id)).toBe(true);
    expect(await countChildren(created.body.id)).toEqual({ lines: 1, milestones: 1, activity: 1 });
  });
});

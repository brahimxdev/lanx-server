import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ActivityModule, ActivityRecorder } from "@/core/activity/index.js";
import { NumberingModule } from "@/core/numbering/index.js";
import { OutboxCoreModule } from "@/core/outbox/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertProposal } from "../../../../test/factories/proposals.js";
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

interface ActivityItem {
  id: string;
  action: string;
}

describe("Proposal activity", () => {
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
  const activityOf = (id: string, query: Record<string, string | number> = {}, as = tokenA) =>
    http().get(`/proposals/${id}/activity`).query(query).set(authHeader(as));

  const createAndUpdate = async (): Promise<string> => {
    const created = await http()
      .post("/proposals")
      .set(authHeader(tokenA))
      .send({ clientId: clientA.id, title: "Brand refresh", currency: "USD" });
    expect(created.status).toBe(201);
    const updated = await http()
      .patch(`/proposals/${created.body.id}`)
      .set(authHeader(tokenA))
      .send({ title: "Brand refresh v2" });
    expect(updated.status).toBe(200);
    return created.body.id;
  };

  it("lists proposal.updated then proposal.created, newest first", async () => {
    const id = await createAndUpdate();

    const res = await activityOf(id);

    expect(res.status).toBe(200);
    expect(res.body.nextCursor).toBeNull();
    expect(res.body.data).toEqual([
      {
        id: expect.any(String),
        action: "proposal.updated",
        actor: "owner",
        occurredAt: expect.any(String),
        data: { revision: 0 },
      },
      {
        id: expect.any(String),
        action: "proposal.created",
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

    expect(first.body.data.map((e: ActivityItem) => e.action)).toEqual(["proposal.updated"]);
    expect(first.body.nextCursor).toEqual(expect.any(String));
    expect(second.body.data.map((e: ActivityItem) => e.action)).toEqual(["proposal.created"]);
    expect(second.body.nextCursor).toBeNull();
  });

  it("lists only this proposal's events", async () => {
    const id = await createAndUpdate();
    await createAndUpdate();

    const res = await activityOf(id);

    expect(res.body.data).toHaveLength(2);
  });

  it("returns an empty timeline for a proposal with no events", async () => {
    const { proposal } = await insertProposal(db, ownerA.id, clientA.id);

    const res = await activityOf(proposal.id);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: [], nextCursor: null });
  });

  it("answers 404 for an unknown proposal", async () => {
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
        subjectType: "proposal",
        subjectId: id,
        action: "proposal.updated",
        actor: "owner",
      }),
    );

    await expectOwnerIsolation(app, tokenB, id, [
      { method: "get", path: (proposalId) => `/proposals/${proposalId}/activity` },
    ]);
  });

  it.each([[{ limit: 0 }], [{ limit: 101 }], [{ sort: "oldest" }]])(
    "rejects %j with 422",
    async (query) => {
      const { proposal } = await insertProposal(db, ownerA.id, clientA.id);
      const res = await activityOf(proposal.id, query);
      expect(res.status).toBe(422);
    },
  );

  it("answers 422 for a malformed id", async () => {
    const res = await activityOf("not-a-uuid");
    expect(res.status).toBe(422);
  });
});

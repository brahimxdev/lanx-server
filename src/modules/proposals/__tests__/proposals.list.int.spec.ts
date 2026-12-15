import type { INestApplication } from "@nestjs/common";
import { asc, desc, eq } from "drizzle-orm";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ActivityModule } from "@/core/activity/index.js";
import { encodeCursor } from "@/core/http/index.js";
import { NumberingModule } from "@/core/numbering/index.js";
import { OutboxCoreModule } from "@/core/outbox/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertArchivedClient, insertClient } from "../../../../test/factories/clients.js";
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
import { PROPOSAL_SORTS, type ProposalSort } from "../proposals.schemas.js";
import { proposals } from "../proposals.tables.js";

type Query = Record<string, string | number>;

interface ListItem {
  id: string;
  number: string;
  status: string;
  clientId: string;
  clientName: string;
  title: string;
}

// TRD §9 rows 27, 33
describe("List and search proposals", () => {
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
    clientA = await insertClient(db, ownerA.id, { companyName: "Acme Ltd" });
    tokenA = await issueAccessToken(app, ownerA.id);
    tokenB = await issueAccessToken(app, ownerB.id);
  });

  const http = () => request(app.getHttpServer());
  const list = (query: Query = {}, as = tokenA) =>
    http().get("/proposals").query(query).set(authHeader(as));

  const listAll = async (query: Query, as = tokenA) => {
    const ids: string[] = [];
    const pageSizes: number[] = [];
    let cursor: string | null | undefined;
    do {
      const res = await list(cursor ? { ...query, cursor } : query, as);
      expect(res.status).toBe(200);
      ids.push(...res.body.data.map((p: ListItem) => p.id));
      pageSizes.push(res.body.data.length);
      cursor = res.body.nextCursor;
      expect(pageSizes.length).toBeLessThan(200);
    } while (cursor);
    return { ids, pageSizes };
  };

  const expectedOrder = async (ownerId: string, sort: ProposalSort) => {
    const rows = await db
      .select({ id: proposals.id })
      .from(proposals)
      .where(eq(proposals.ownerId, ownerId))
      .orderBy(sort === "createdAt" ? asc(proposals.id) : desc(proposals.id));
    return rows.map((r) => r.id);
  };

  const titlesOf = (res: request.Response) => res.body.data.map((p: ListItem) => p.title).sort();

  it.each(PROPOSAL_SORTS.map((sort) => [sort] as [ProposalSort]))(
    "pages 60 proposals with limit=25 sorted by %s, every row once and in order",
    async (sort) => {
      for (let i = 0; i < 60; i++) await insertProposal(db, ownerA.id, clientA.id);

      const { ids, pageSizes } = await listAll({ sort, limit: 25 });

      expect(pageSizes).toEqual([25, 25, 10]);
      expect(new Set(ids).size).toBe(60);
      expect(ids).toEqual(await expectedOrder(ownerA.id, sort));
    },
  );

  it("defaults to newest first with 25 per page", async () => {
    for (let i = 0; i < 30; i++) await insertProposal(db, ownerA.id, clientA.id);

    const res = await list();

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(25);
    expect(res.body.nextCursor).toEqual(expect.any(String));
    const newest = (await expectedOrder(ownerA.id, "-createdAt")).slice(0, 25);
    expect(res.body.data.map((p: ListItem) => p.id)).toEqual(newest);
  });

  it("returns the list item shape with the client's name", async () => {
    const { proposal } = await insertProposal(db, ownerA.id, clientA.id, {
      validUntilOn: "2027-01-31",
    });

    const res = await list();

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      data: [
        {
          id: proposal.id,
          number: proposal.number,
          status: "draft",
          clientId: clientA.id,
          clientName: "Acme Ltd",
          title: proposal.title,
          currency: "USD",
          total: proposal.total,
          validUntilOn: "2027-01-31",
          sentAt: null,
          acceptedAt: null,
          createdAt: proposal.createdAt.toISOString(),
          updatedAt: proposal.updatedAt.toISOString(),
        },
      ],
      nextCursor: null,
    });
  });

  it("names an archived client and a person client", async () => {
    const archived = await insertArchivedClient(db, ownerA.id, { companyName: "Gone Co" });
    const person = await insertClient(db, ownerA.id, {
      companyName: null,
      firstName: "Ada",
      lastName: "Obi",
    });
    await insertProposal(db, ownerA.id, archived.id, { title: "Old work" });
    await insertProposal(db, ownerA.id, person.id, { title: "Portrait" });

    const res = await list();

    const names = Object.fromEntries(
      res.body.data.map((p: ListItem) => [p.title, p.clientName] as const),
    );
    expect(names).toEqual({ "Old work": "Gone Co", Portrait: "Ada Obi" });
  });

  it("filters by status", async () => {
    await insertProposal(db, ownerA.id, clientA.id, { title: "Draft one" });
    await insertSentProposal(db, ownerA.id, clientA.id, { title: "Sent one" });

    const sent = await list({ status: "sent" });
    const drafts = await list({ status: "draft" });

    expect(titlesOf(sent)).toEqual(["Sent one"]);
    expect(sent.body.data[0].sentAt).toEqual(expect.any(String));
    expect(titlesOf(drafts)).toEqual(["Draft one"]);
  });

  it("filters by client", async () => {
    const other = await insertClient(db, ownerA.id, { companyName: "Beta Co" });
    await insertProposal(db, ownerA.id, clientA.id, { title: "For Acme" });
    await insertProposal(db, ownerA.id, other.id, { title: "For Beta" });

    const res = await list({ clientId: other.id });

    expect(titlesOf(res)).toEqual(["For Beta"]);
    expect(res.body.data[0].clientName).toBe("Beta Co");
  });

  it("searches title and number case-insensitively", async () => {
    await insertProposal(db, ownerA.id, clientA.id, { title: "Brand Refresh", number: "PRO-0001" });
    await insertProposal(db, ownerA.id, clientA.id, { title: "Website", number: "PRO-0002" });
    await insertProposal(db, ownerA.id, clientA.id, { title: "Logo", number: "PRO-0103" });

    expect(titlesOf(await list({ q: "brand" }))).toEqual(["Brand Refresh"]);
    expect(titlesOf(await list({ q: "pro-0002" }))).toEqual(["Website"]);
    expect(titlesOf(await list({ q: "010" }))).toEqual(["Logo"]);
    expect(titlesOf(await list({ q: "  WEB  " }))).toEqual(["Website"]);
  });

  it("matches %, _ and \\ literally (§9 row 33)", async () => {
    await insertProposal(db, ownerA.id, clientA.id, { title: "50% deposit" });
    await insertProposal(db, ownerA.id, clientA.id, { title: "500 units" });
    await insertProposal(db, ownerA.id, clientA.id, { title: "a_b test" });
    await insertProposal(db, ownerA.id, clientA.id, { title: "axb test" });
    await insertProposal(db, ownerA.id, clientA.id, { title: String.raw`back\slash` });

    expect(titlesOf(await list({ q: "50%" }))).toEqual(["50% deposit"]);
    expect(titlesOf(await list({ q: "a_b" }))).toEqual(["a_b test"]);
    expect(titlesOf(await list({ q: "\\" }))).toEqual([String.raw`back\slash`]);
    expect(titlesOf(await list({ q: "%" }))).toEqual(["50% deposit"]);
  });

  it("combines filters and pages through the result", async () => {
    const other = await insertClient(db, ownerA.id);
    for (let i = 0; i < 7; i++) {
      await insertProposal(db, ownerA.id, clientA.id, { title: `Retainer ${i}` });
    }
    await insertProposal(db, ownerA.id, other.id, { title: "Retainer elsewhere" });
    await insertProposal(db, ownerA.id, clientA.id, { title: "Unrelated" });

    const { ids, pageSizes } = await listAll({
      q: "retainer",
      clientId: clientA.id,
      status: "draft",
      limit: 3,
    });

    expect(pageSizes).toEqual([3, 3, 1]);
    expect(new Set(ids).size).toBe(7);
  });

  it("never returns another owner's proposals (§9 row 27)", async () => {
    const clientB = await insertClient(db, ownerB.id, { companyName: "Acme Ltd" });
    for (let i = 0; i < 3; i++) {
      await insertProposal(db, ownerA.id, clientA.id, { title: "Brand refresh" });
    }
    const { proposal: ofB } = await insertProposal(db, ownerB.id, clientB.id, {
      title: "Brand refresh",
    });

    const asB = await listAll({ limit: 1 }, tokenB);
    expect(asB.ids).toEqual([ofB.id]);

    const searched = await list({ q: "brand" }, tokenB);
    expect(searched.body.data.map((p: ListItem) => p.id)).toEqual([ofB.id]);

    const byAsClient = await list({ clientId: clientA.id }, tokenB);
    expect(byAsClient.body.data).toEqual([]);

    const forged = encodeCursor("-createdAt", { id: "ffffffff-ffff-7fff-bfff-ffffffffffff" });
    const forgedRes = await list({ cursor: forged }, tokenB);
    expect(forgedRes.body.data.map((p: ListItem) => p.id)).toEqual([ofB.id]);
  });

  it("answers 400 INVALID_CURSOR for a cursor made for the other sort", async () => {
    for (let i = 0; i < 3; i++) await insertProposal(db, ownerA.id, clientA.id);
    const first = await list({ sort: "createdAt", limit: 1 });

    const res = await list({ sort: "-createdAt", cursor: first.body.nextCursor });

    expect(res.status).toBe(400);
    expect(res.body.errorCode).toBe("INVALID_CURSOR");
  });

  it("keeps A's real cursor inside B's rows", async () => {
    const clientB = await insertClient(db, ownerB.id);
    for (let i = 0; i < 3; i++) await insertProposal(db, ownerA.id, clientA.id);
    const { proposal: ofB } = await insertProposal(db, ownerB.id, clientB.id);
    const pageOfA = await list({ limit: 1 });

    const res = await list({ cursor: pageOfA.body.nextCursor }, tokenB);

    expect(res.status).toBe(200);
    expect(res.body.data.every((p: ListItem) => p.id === ofB.id)).toBe(true);
  });

  it.each([
    [{ status: "pending" }],
    [{ clientId: "not-a-uuid" }],
    [{ q: "" }],
    [{ q: "x".repeat(101) }],
    [{ sort: "title" }],
    [{ limit: 0 }],
    [{ limit: 101 }],
    [{ unknown: "1" }],
  ])("rejects %j with 422", async (query) => {
    const res = await list(query);
    expect(res.status).toBe(422);
    expect(res.body.errorCode).toBe("VALIDATION_FAILED");
  });

  it("requires authentication", async () => {
    const res = await http().get("/proposals");
    expect(res.status).toBe(401);
  });
});

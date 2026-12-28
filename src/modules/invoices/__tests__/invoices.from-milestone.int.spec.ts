import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { activityEvents } from "@/core/activity/index.js";
import { MAX_MINOR_AMOUNT } from "@/core/money/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import { ProjectsRepository } from "@/modules/projects/projects.repository.js";
import { milestones, projects } from "@/modules/projects/projects.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertArchivedClient, insertClient } from "../../../../test/factories/clients.js";
import {
  insertArchivedProject,
  insertCompletedProject,
  insertProject,
} from "../../../../test/factories/projects.js";
import { insertUser } from "../../../../test/factories/users.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import { createInvoicesTestApp } from "../../../../test/helpers/invoices-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";
import { invoices } from "../invoices.tables.js";

// TRD §9 rows 2, 4, 11, 20
describe("Create invoices from milestones", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let ownerA: UserRow;
  let ownerB: UserRow;
  let clientA: ClientRow;
  let tokenA: string;

  beforeAll(async () => {
    db = connectTestDatabase();
    redis = connectTestRedis();
    ({ app } = await createInvoicesTestApp(db));
  });

  afterAll(async () => {
    await app.close();
    await redis.quit();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    await flushTestRedis(redis);
    ownerA = await insertUser(db);
    ownerB = await insertUser(db);
    clientA = await insertClient(db, ownerA.id);
    tokenA = await issueAccessToken(app, ownerA.id);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const http = () => request(app.getHttpServer());
  const createInvoice = (body: object) =>
    http()
      .post("/invoices")
      .set(authHeader(tokenA))
      .set("Idempotency-Key", randomUUID())
      .send(body);
  const billMilestone = (milestoneId: string) =>
    createInvoice({ source: "milestone", milestoneId });
  const createCustom = () =>
    createInvoice({ source: "custom", clientId: clientA.id, currency: "USD" });

  const reloadMilestone = async (id: string) => {
    const [row] = await db.select().from(milestones).where(eq(milestones.id, id));
    return row;
  };

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  it.each([
    ["a pending milestone", insertProject],
    ["a completed milestone of a completed project", insertCompletedProject],
  ])("drafts %s with the project's terms, and GET returns the same", async (_label, insert) => {
    const { project, milestones: rows } = await insert(db, ownerA.id, clientA.id, {
      currency: "EUR",
    });
    const delivery = rows[1]!;

    const res = await billMilestone(delivery.id);

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      number: "INV-0001",
      status: "draft",
      clientId: clientA.id,
      projectId: project.id,
      milestoneId: delivery.id,
      currency: "EUR",
      subtotal: 100000,
      discount: 0,
      taxRateBps: 750,
      tax: 7500,
      total: 107500,
      amountDue: 107500,
      dueOn: null,
      notes: null,
      problems: [],
    });
    expect(res.body.lineItems).toEqual([
      {
        id: expect.any(String),
        kind: "milestone",
        description: "Delivery",
        quantity: 1,
        unitAmount: 100000,
        amount: 100000,
      },
    ]);
    expect(await reloadMilestone(delivery.id)).toMatchObject({
      invoiceId: res.body.id,
      autoInvoiceHandledAt: expect.any(Date),
      status: delivery.status,
    });
    expect(await reloadMilestone(rows[0]!.id)).toEqual(rows[0]);

    const fetched = await http().get(`/invoices/${res.body.id}`).set(authHeader(tokenA));
    expect(fetched.status).toBe(200);
    expect(fetched.body).toEqual(res.body);
  });

  it("copies no private description from the project or the milestone", async () => {
    const { milestones: rows } = await insertProject(db, ownerA.id, clientA.id);

    const res = await billMilestone(rows[1]!.id);

    expect(res.status).toBe(201);
    expect(res.text).not.toContain("Kick-off call on Monday.");
    expect(res.text).not.toContain("Final files");
  });

  it("records invoice.created by the owner with the milestone's id", async () => {
    const { milestones: rows } = await insertProject(db, ownerA.id, clientA.id);

    const res = await billMilestone(rows[0]!.id);

    expect(
      await db.select().from(activityEvents).where(eq(activityEvents.subjectId, res.body.id)),
    ).toEqual([
      expect.objectContaining({
        ownerId: ownerA.id,
        subjectType: "invoice",
        action: "invoice.created",
        actor: "owner",
        data: { milestoneId: rows[0]!.id },
      }),
    ]);
  });

  it("refuses a second invoice: 409 PROJECT_MILESTONE_INVOICED, other milestones still billable", async () => {
    const { milestones: rows } = await insertProject(db, ownerA.id, clientA.id);
    const first = await billMilestone(rows[0]!.id);

    expectProblem(await billMilestone(rows[0]!.id), "PROJECT_MILESTONE_INVOICED", 409);

    expect(await reloadMilestone(rows[0]!.id)).toMatchObject({ invoiceId: first.body.id });
    expect((await billMilestone(rows[1]!.id)).body.number).toBe("INV-0002");
  });

  // §9 row 4
  it("creates one invoice and uses one number when billed twice at once", async () => {
    const { project, milestones: rows } = await insertProject(db, ownerA.id, clientA.id);
    const lock = vi.spyOn(app.get(ProjectsRepository, { strict: false }), "lockForOwner");

    const { pending } = await db.transaction(async (tx) => {
      await tx.select().from(projects).where(eq(projects.id, project.id)).for("update");
      const both = Promise.all([billMilestone(rows[0]!.id), billMilestone(rows[0]!.id)]);
      await vi.waitFor(() => expect(lock).toHaveBeenCalledTimes(2));
      return { pending: both };
    });
    const results = await pending;

    const created = results.find((res) => res.status === 201);
    const refused = results.find((res) => res.status !== 201);
    expectProblem(refused!, "PROJECT_MILESTONE_INVOICED", 409);
    expect(await db.$count(invoices)).toBe(1);
    expect(await reloadMilestone(rows[0]!.id)).toMatchObject({ invoiceId: created!.body.id });
    expect((await createCustom()).body.number).toBe("INV-0002");
  });

  // §9 row 11
  it("refuses an archived project: 409 PROJECT_INVALID_STATE", async () => {
    const { milestones: rows } = await insertArchivedProject(db, ownerA.id, clientA.id);

    expectProblem(await billMilestone(rows[0]!.id), "PROJECT_INVALID_STATE", 409);

    expect(await db.$count(invoices)).toBe(0);
    expect(await reloadMilestone(rows[0]!.id)).toEqual(rows[0]);
  });

  // §9 row 20
  it("still drafts for an archived client", async () => {
    const archived = await insertArchivedClient(db, ownerA.id);
    const { milestones: rows } = await insertProject(db, ownerA.id, archived.id);

    const res = await billMilestone(rows[0]!.id);

    expect(res.status).toBe(201);
    expect(res.body.clientId).toBe(archived.id);
  });

  // §9 row 2
  it("refuses a tax that takes the total over MAX_MINOR_AMOUNT: 422 at milestoneId", async () => {
    const { milestones: rows } = await insertProject(db, ownerA.id, clientA.id, {
      taxRateBps: 1,
      milestones: [{ position: 0, title: "Everything", amount: MAX_MINOR_AMOUNT }],
    });

    const res = await billMilestone(rows[0]!.id);

    expectProblem(res, "VALIDATION_FAILED", 422);
    expect(res.body.errors).toEqual([expect.objectContaining({ path: "milestoneId" })]);
    expect(await db.$count(invoices)).toBe(0);
    expect(await reloadMilestone(rows[0]!.id)).toEqual(rows[0]);
  });

  it("answers 404 NOT_FOUND for an unknown milestone", async () => {
    expectProblem(await billMilestone(randomUUID()), "NOT_FOUND", 404);
  });

  it("answers 404 NOT_FOUND for another owner's milestone and leaves it untouched", async () => {
    const clientB = await insertClient(db, ownerB.id);
    const { milestones: rows } = await insertProject(db, ownerB.id, clientB.id);

    expectProblem(await billMilestone(rows[0]!.id), "NOT_FOUND", 404);

    expect(await reloadMilestone(rows[0]!.id)).toEqual(rows[0]);
    expect(await db.$count(invoices)).toBe(0);
  });

  it.each([
    ["a missing milestoneId", { milestoneId: undefined }],
    ["a malformed milestoneId", { milestoneId: "nope" }],
    ["a custom field", { notes: "x" }],
  ])("refuses %s: 422 VALIDATION_FAILED", async (_label, overrides) => {
    const { milestones: rows } = await insertProject(db, ownerA.id, clientA.id);

    expectProblem(
      await createInvoice({ source: "milestone", milestoneId: rows[0]!.id, ...overrides }),
      "VALIDATION_FAILED",
      422,
    );
    expect(await db.$count(invoices)).toBe(0);
  });
});

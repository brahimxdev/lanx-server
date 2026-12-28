import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { activityEvents } from "@/core/activity/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import { ProjectsRepository } from "@/modules/projects/projects.repository.js";
import { type MilestoneRow, milestones, projects } from "@/modules/projects/projects.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
import {
  insertOpenInvoice,
  insertPaidInvoice,
  insertVoidInvoice,
} from "../../../../test/factories/invoices.js";
import { buildMilestones, insertProject } from "../../../../test/factories/projects.js";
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
import { invoiceLineItems, invoices } from "../invoices.tables.js";

const SENT_INVOICES = [
  ["open", insertOpenInvoice],
  ["paid", insertPaidInvoice],
  ["void", insertVoidInvoice],
] as const;

// TRD §9 rows 8, 22
describe("Delete invoices", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let ownerA: UserRow;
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
    clientA = await insertClient(db, ownerA.id);
    tokenA = await issueAccessToken(app, ownerA.id);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const http = () => request(app.getHttpServer());
  const createInvoice = () =>
    http()
      .post("/invoices")
      .set(authHeader(tokenA))
      .set("Idempotency-Key", randomUUID())
      .send({
        source: "custom",
        clientId: clientA.id,
        currency: "USD",
        lineItems: [{ description: "Design", quantity: 1, unitAmount: 50000 }],
      });
  const deleteInvoice = (id: string) => http().delete(`/invoices/${id}`).set(authHeader(tokenA));

  const countRows = async (id: string) => ({
    invoices: await db.$count(invoices, eq(invoices.id, id)),
    lines: await db.$count(invoiceLineItems, eq(invoiceLineItems.invoiceId, id)),
    activity: await db.$count(activityEvents, eq(activityEvents.subjectId, id)),
  });

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  it("deletes a draft with its lines and activity: 204, other invoices kept", async () => {
    const kept = await createInvoice();
    const removed = await createInvoice();
    expect(await countRows(removed.body.id)).toEqual({ invoices: 1, lines: 1, activity: 1 });

    const res = await deleteInvoice(removed.body.id);

    expect(res.status).toBe(204);
    expect(res.text).toBe("");
    expect(await countRows(removed.body.id)).toEqual({ invoices: 0, lines: 0, activity: 0 });
    expect(await countRows(kept.body.id)).toEqual({ invoices: 1, lines: 1, activity: 1 });
  });

  it("never reuses the number of a deleted draft", async () => {
    const first = await createInvoice();
    expect(first.body.number).toBe("INV-0001");
    await deleteInvoice(first.body.id);

    expect((await createInvoice()).body.number).toBe("INV-0002");
  });

  // §9 row 22
  it.each(SENT_INVOICES)(
    "refuses to delete an invoice that is %s: 409 INVOICE_INVALID_STATE, nothing deleted",
    async (_status, insert) => {
      const { invoice } = await insert(db, ownerA.id, clientA.id);

      expectProblem(await deleteInvoice(invoice.id), "INVOICE_INVALID_STATE", 409);
      expect(await countRows(invoice.id)).toMatchObject({ invoices: 1, lines: 2 });
    },
  );

  it("answers 404 NOT_FOUND for an unknown id", async () => {
    expectProblem(await deleteInvoice(randomUUID()), "NOT_FOUND", 404);
  });

  describe("a milestone invoice", () => {
    const billMilestone = (milestoneId: string) =>
      http()
        .post("/invoices")
        .set(authHeader(tokenA))
        .set("Idempotency-Key", randomUUID())
        .send({ source: "milestone", milestoneId });
    const editFirstAmount = (projectId: string, rows: MilestoneRow[], amount: number) =>
      http()
        .patch(`/projects/${projectId}`)
        .set(authHeader(tokenA))
        .send({
          schedule: {
            billingType: "milestone",
            totalAmount: amount + rows[1]!.amount,
            milestones: rows.map((row, i) => ({
              id: row.id,
              title: row.title,
              description: row.description,
              amount: i === 0 ? amount : row.amount,
              dueOn: row.dueOn,
              invoiceTrigger: row.invoiceTrigger,
            })),
          },
        });
    const reloadMilestone = async (id: string) => {
      const [row] = await db.select().from(milestones).where(eq(milestones.id, id));
      return row;
    };

    // §9 row 8
    it("unlinks the milestone, keeps its marker and lets it be billed again", async () => {
      const { milestones: rows } = await insertProject(db, ownerA.id, clientA.id);
      const first = await billMilestone(rows[0]!.id);
      const handledAt = (await reloadMilestone(rows[0]!.id))?.autoInvoiceHandledAt;
      expect(handledAt).toBeInstanceOf(Date);

      expect((await deleteInvoice(first.body.id)).status).toBe(204);

      expect(await countRows(first.body.id)).toEqual({ invoices: 0, lines: 0, activity: 0 });
      expect(await reloadMilestone(rows[0]!.id)).toMatchObject({
        invoiceId: null,
        autoInvoiceHandledAt: handledAt,
      });
      const second = await billMilestone(rows[0]!.id);
      expect(second.status).toBe(201);
      expect(second.body).toMatchObject({ number: "INV-0002", milestoneId: rows[0]!.id });
    });

    it("lets the milestone be edited again", async () => {
      const { project, milestones: rows } = await insertProject(db, ownerA.id, clientA.id);
      const invoice = await billMilestone(rows[0]!.id);
      expectProblem(
        await editFirstAmount(project.id, rows, 1000),
        "PROJECT_MILESTONE_INVOICED",
        409,
      );

      await deleteInvoice(invoice.body.id);

      expect((await editFirstAmount(project.id, rows, 1000)).status).toBe(200);
      expect(await reloadMilestone(rows[0]!.id)).toMatchObject({ amount: 1000 });
    });

    it("lets the milestone be reopened again", async () => {
      const { milestones: rows } = await insertProject(db, ownerA.id, clientA.id, {
        milestones: buildMilestones().map((item) => ({
          ...item,
          status: "completed",
          completedAt: new Date(),
        })),
      });
      const reopen = () => http().post(`/milestones/${rows[0]!.id}/reopen`).set(authHeader(tokenA));
      const invoice = await billMilestone(rows[0]!.id);
      expectProblem(await reopen(), "PROJECT_MILESTONE_INVOICED", 409);

      await deleteInvoice(invoice.body.id);

      expect((await reopen()).status).toBe(200);
      expect(await reloadMilestone(rows[0]!.id)).toMatchObject({ status: "pending" });
    });

    it.each([
      ["the delete is first", true, 200],
      ["the edit is first", false, 409],
    ])("doesn't deadlock with a schedule edit when %s", async (_label, deleteFirst, editStatus) => {
      const { project, milestones: rows } = await insertProject(db, ownerA.id, clientA.id);
      const invoice = await billMilestone(rows[0]!.id);
      const lock = vi.spyOn(app.get(ProjectsRepository, { strict: false }), "lockForOwner");
      const remove = async () => (await deleteInvoice(invoice.body.id)).status;
      const edit = async () => (await editFirstAmount(project.id, rows, 1000)).status;

      const { removed, edited } = await db.transaction(async (tx) => {
        await tx.select().from(projects).where(eq(projects.id, project.id)).for("update");
        const started: Partial<Record<"removed" | "edited", Promise<number>>> = {};
        const start = [() => (started.removed = remove()), () => (started.edited = edit())];
        for (const [i, run] of (deleteFirst ? start : start.reverse()).entries()) {
          void run();
          await vi.waitFor(() => expect(lock).toHaveBeenCalledTimes(i + 1));
        }
        return started;
      });

      expect(await removed).toBe(204);
      expect(await edited).toBe(editStatus);
      expect(await reloadMilestone(rows[0]!.id)).toMatchObject({
        invoiceId: null,
        amount: deleteFirst ? 1000 : rows[0]!.amount,
      });
    });
  });
});

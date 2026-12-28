import { randomUUID } from "node:crypto";
import { type INestApplication, Logger } from "@nestjs/common";
import { eq, sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityRecorder, activityEvents } from "@/core/activity/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import { ProjectsRepository } from "@/modules/projects/projects.repository.js";
import { type MilestoneRow, milestones, projects } from "@/modules/projects/projects.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
import { insertClient } from "../../../../test/factories/clients.js";
import {
  insertInvoice,
  insertOpenInvoice,
  insertPaidInvoice,
} from "../../../../test/factories/invoices.js";
import { insertProject } from "../../../../test/factories/projects.js";
import { insertVerifiedUser } from "../../../../test/factories/users.js";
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

// TRD §9 rows 8, 22, 24, 36 (revocation)
describe("Void invoices", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let clock: FakeClock;
  let ownerA: UserRow;
  let clientA: ClientRow;
  let tokenA: string;

  beforeAll(async () => {
    db = connectTestDatabase();
    redis = connectTestRedis();
    ({ app, clock } = await createInvoicesTestApp(db));
  });

  afterAll(async () => {
    await app.close();
    await redis.quit();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    await flushTestRedis(redis);
    clock.set(new Date("2026-12-31T09:00:00.000Z"));
    ownerA = await insertVerifiedUser(db, { timezone: "UTC" });
    clientA = await insertClient(db, ownerA.id);
    tokenA = await issueAccessToken(app, ownerA.id);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const http = () => request(app.getHttpServer());
  const getInvoice = (id: string) => http().get(`/invoices/${id}`).set(authHeader(tokenA));
  const reload = async (id: string) => {
    const [row] = await db.select().from(invoices).where(eq(invoices.id, id));
    return row;
  };
  const activityOf = (id: string) =>
    db.select().from(activityEvents).where(eq(activityEvents.subjectId, id));
  const outboxTopics = async () => {
    const { rows } = await db.execute<{ topic: string }>(
      sql`select topic from nest_outbox.messages order by seq`,
    );
    return rows.map(({ topic }) => topic);
  };
  const failAfterRecording = () => {
    const recorder = app.get(ActivityRecorder, { strict: false });
    const record = recorder.record.bind(recorder);
    vi.spyOn(recorder, "record").mockImplementationOnce(async (...args) => {
      await record(...args);
      throw new Error("Failure after the activity row was added");
    });
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
  };

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };
  const voidInvoice = (id: string, body: object = {}) =>
    http().post(`/invoices/${id}/void`).set(authHeader(tokenA)).send(body);
  const insertOpen = async (overrides: Parameters<typeof insertOpenInvoice>[3] = {}) =>
    (await insertOpenInvoice(db, ownerA.id, clientA.id, overrides)).invoice;

  it("voids an open invoice: 200, link revoked, reason kept out of the activity", async () => {
    const invoice = await insertOpen();
    expect((await getInvoice(invoice.id)).body.publicUrl).toEqual(expect.any(String));

    const res = await voidInvoice(invoice.id, { reason: "  Wrong client  " });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: invoice.id,
      number: invoice.number,
      status: "void",
      publicUrl: null,
      voidedAt: "2026-12-31T09:00:00.000Z",
      voidReason: "Wrong client",
    });
    expect((await getInvoice(invoice.id)).body).toEqual(res.body);
    expect(await reload(invoice.id)).toMatchObject({
      publicTokenHash: invoice.publicTokenHash,
      publicTokenRevokedAt: clock.now(),
    });
    const activity = await activityOf(invoice.id);
    expect(activity).toEqual([
      expect.objectContaining({ action: "invoice.voided", actor: "owner" }),
    ]);
    expect(JSON.stringify(activity)).not.toContain("Wrong client");
    expect(await outboxTopics()).toEqual([]);
  });

  it.each([[{}], [{ reason: null }], [{ reason: "  " }]])(
    "stores no reason for %j",
    async (body) => {
      const invoice = await insertOpen();

      const res = await voidInvoice(invoice.id, body);

      expect(res.status).toBe(200);
      expect(res.body.voidReason).toBeNull();
    },
  );

  it("answers 200 unchanged when already void, with one activity row", async () => {
    const invoice = await insertOpen();
    const first = await voidInvoice(invoice.id, { reason: "First" });
    clock.set(new Date("2027-01-01T09:00:00.000Z"));

    const second = await voidInvoice(invoice.id, { reason: "Second" });

    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(await activityOf(invoice.id)).toHaveLength(1);
  });

  // §9 row 24
  it("refuses a partly paid invoice: 409 INVOICE_HAS_PAYMENTS", async () => {
    const invoice = await insertOpen({ amountPaid: 50000, amountDue: 154250 });

    expectProblem(await voidInvoice(invoice.id), "INVOICE_HAS_PAYMENTS", 409);
    expect(await reload(invoice.id)).toEqual(invoice);
  });

  it("refuses a paid invoice with the same code, not INVOICE_INVALID_STATE", async () => {
    const { invoice } = await insertPaidInvoice(db, ownerA.id, clientA.id);

    expectProblem(await voidInvoice(invoice.id), "INVOICE_HAS_PAYMENTS", 409);
    expect(await reload(invoice.id)).toEqual(invoice);
  });

  // §9 row 22
  it("refuses a draft: 409 INVOICE_INVALID_STATE", async () => {
    const { invoice } = await insertInvoice(db, ownerA.id, clientA.id);

    expectProblem(await voidInvoice(invoice.id), "INVOICE_INVALID_STATE", 409);
    expect(await reload(invoice.id)).toEqual(invoice);
  });

  it.each([
    ["an unknown field", { reason: "x", status: "void" }],
    ["a reason over 1000 characters", { reason: "x".repeat(1001) }],
  ])("refuses %s: 422 VALIDATION_FAILED", async (_label, body) => {
    const invoice = await insertOpen();

    expectProblem(await voidInvoice(invoice.id, body), "VALIDATION_FAILED", 422);
    expect(await reload(invoice.id)).toEqual(invoice);
  });

  it("answers 404 NOT_FOUND for an unknown id", async () => {
    expectProblem(await voidInvoice(randomUUID()), "NOT_FOUND", 404);
  });

  describe("a milestone invoice", () => {
    const billMilestone = (milestoneId: string) =>
      http()
        .post("/invoices")
        .set(authHeader(tokenA))
        .set("Idempotency-Key", randomUUID())
        .send({ source: "milestone", milestoneId });
    const billAndSend = async (milestoneId: string): Promise<string> => {
      const { body } = await billMilestone(milestoneId).expect(201);
      await http()
        .post(`/invoices/${body.id}/send`)
        .set(authHeader(tokenA))
        .set("Idempotency-Key", randomUUID())
        .expect(200);
      return body.id;
    };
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
      const milestoneId = rows[0]!.id;
      const invoiceId = await billAndSend(milestoneId);
      const handledAt = (await reloadMilestone(milestoneId))?.autoInvoiceHandledAt;
      expect(handledAt).toBeInstanceOf(Date);

      const res = await voidInvoice(invoiceId);

      expect(res.status).toBe(200);
      expect(res.body.milestoneId).toBeNull();
      expect(await reloadMilestone(milestoneId)).toMatchObject({
        invoiceId: null,
        autoInvoiceHandledAt: handledAt,
      });
      const again = await billMilestone(milestoneId);
      expect(again.status).toBe(201);
      expect(again.body).toMatchObject({ number: "INV-0002", milestoneId });
    });

    it("doesn't unlink the new invoice when the void is repeated", async () => {
      const { milestones: rows } = await insertProject(db, ownerA.id, clientA.id);
      const invoiceId = await billAndSend(rows[0]!.id);
      await voidInvoice(invoiceId);
      const again = await billMilestone(rows[0]!.id);

      expect((await voidInvoice(invoiceId)).status).toBe(200);

      expect((await reloadMilestone(rows[0]!.id))?.invoiceId).toBe(again.body.id);
    });

    it("keeps the invoice open and linked when the transaction rolls back", async () => {
      const { milestones: rows } = await insertProject(db, ownerA.id, clientA.id);
      const invoiceId = await billAndSend(rows[0]!.id);
      const before = await reload(invoiceId);
      failAfterRecording();

      expect((await voidInvoice(invoiceId)).status).toBe(500);

      expect(await reload(invoiceId)).toEqual(before);
      expect((await reloadMilestone(rows[0]!.id))?.invoiceId).toBe(invoiceId);
    });

    it.each([
      ["the void is first", true, 200],
      ["the edit is first", false, 409],
    ])("doesn't deadlock with a schedule edit when %s", async (_label, voidFirst, editStatus) => {
      const { project, milestones: rows } = await insertProject(db, ownerA.id, clientA.id);
      const invoiceId = await billAndSend(rows[0]!.id);
      const lock = vi.spyOn(app.get(ProjectsRepository, { strict: false }), "lockForOwner");
      const cancel = async () => (await voidInvoice(invoiceId)).status;
      const edit = async () => (await editFirstAmount(project.id, rows, 1000)).status;

      const { voided, edited } = await db.transaction(async (tx) => {
        await tx.select().from(projects).where(eq(projects.id, project.id)).for("update");
        const started: Partial<Record<"voided" | "edited", Promise<number>>> = {};
        const start = [() => (started.voided = cancel()), () => (started.edited = edit())];
        for (const [i, run] of (voidFirst ? start : start.reverse()).entries()) {
          void run();
          await vi.waitFor(() => expect(lock).toHaveBeenCalledTimes(i + 1));
        }
        return started;
      });

      expect(await voided).toBe(200);
      expect(await edited).toBe(editStatus);
      expect(await reloadMilestone(rows[0]!.id)).toMatchObject({
        invoiceId: null,
        amount: voidFirst ? 1000 : rows[0]!.amount,
      });
    });
  });
});

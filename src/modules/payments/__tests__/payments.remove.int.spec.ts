import { randomUUID } from "node:crypto";
import { type INestApplication, Logger } from "@nestjs/common";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityRecorder, activityEvents } from "@/core/activity/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import { invoices } from "@/modules/invoices/invoices.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertOpenInvoice } from "../../../../test/factories/invoices.js";
import { insertVerifiedUser } from "../../../../test/factories/users.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import { createPaymentsTestApp } from "../../../../test/helpers/payments-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";
import { PaymentsRepository } from "../payments.repository.js";
import { payments } from "../payments.tables.js";

// TRD §9 rows 24, 27
describe("Remove a payment", () => {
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
    ({ app, clock } = await createPaymentsTestApp(db));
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
  const reload = async (id: string) => {
    const [row] = await db.select().from(invoices).where(eq(invoices.id, id));
    return row;
  };
  const paymentsOf = (id: string) => db.select().from(payments).where(eq(payments.invoiceId, id));
  const activityOf = (id: string) =>
    db.select().from(activityEvents).where(eq(activityEvents.subjectId, id));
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
  const insertOpen = async (overrides: Parameters<typeof insertOpenInvoice>[3] = {}) =>
    (await insertOpenInvoice(db, ownerA.id, clientA.id, overrides)).invoice;
  const recordPayment = (id: string, body: object = {}, key: string | null = randomUUID()) => {
    const req = http().post(`/invoices/${id}/payments`).set(authHeader(tokenA));
    if (key !== null) req.set("Idempotency-Key", key);
    return req.send({
      amount: 50000,
      method: "bank_transfer",
      paidAt: "2026-12-30T12:00:00.000Z",
      ...body,
    });
  };
  const removePayment = (id: string, paymentId: string) =>
    http().delete(`/invoices/${id}/payments/${paymentId}`).set(authHeader(tokenA));
  const recordId = async (id: string, amount: number): Promise<string> =>
    (await recordPayment(id, { amount }).expect(201)).body.payment.id;

  it("reopens a paid invoice, which can be voided once no payment is left", async () => {
    const invoice = await insertOpen();
    const first = await recordId(invoice.id, 50000);
    const second = await recordId(invoice.id, 154250);
    const voidInvoice = () =>
      http().post(`/invoices/${invoice.id}/void`).set(authHeader(tokenA)).send({});

    expect((await removePayment(invoice.id, second)).status).toBe(204);

    expect(await reload(invoice.id)).toMatchObject({
      status: "open",
      amountPaid: 50000,
      amountDue: 154250,
      paidAt: null,
    });
    expect((await activityOf(invoice.id)).at(-1)).toMatchObject({
      action: "invoice.payment_removed",
      actor: "owner",
      data: { paymentId: second, amount: 154250, method: "bank_transfer" },
    });
    expectProblem(await voidInvoice(), "INVOICE_HAS_PAYMENTS", 409);

    expect((await removePayment(invoice.id, first)).status).toBe(204);
    expect((await voidInvoice()).status).toBe(200);
    expect(await paymentsOf(invoice.id)).toEqual([]);
  });

  // §9 row 27
  it("answers 404 when the payment was already removed", async () => {
    const invoice = await insertOpen();
    const paymentId = await recordId(invoice.id, 50000);
    await removePayment(invoice.id, paymentId).expect(204);

    expectProblem(await removePayment(invoice.id, paymentId), "NOT_FOUND", 404);
    expect(await reload(invoice.id)).toMatchObject({ amountPaid: 0, amountDue: 204250 });
  });

  // §9 row 27. With other payments left, a second reversal would pass the balance CHECK unnoticed.
  it.each([
    ["the only payment", []],
    ["one of two payments", [50000]],
  ])("two removals of %s race: one 204, one 404", async (_label, others) => {
    const invoice = await insertOpen();
    for (const amount of others) await recordId(invoice.id, amount);
    const paymentId = await recordId(invoice.id, 50000);
    const remove = vi.spyOn(app.get(PaymentsRepository, { strict: false }), "deleteForOwner");

    const { responses } = await db.transaction(async (tx) => {
      await tx.select().from(invoices).where(eq(invoices.id, invoice.id)).for("update");
      const both = Promise.all([
        removePayment(invoice.id, paymentId),
        removePayment(invoice.id, paymentId),
      ]);
      await vi.waitFor(() => expect(remove).toHaveBeenCalledTimes(2));
      return { responses: both };
    });

    expect((await responses).map((res) => res.status).sort((a, b) => a - b)).toEqual([204, 404]);
    expect((await reload(invoice.id))?.amountPaid).toBe(others.length * 50000);
    const removed = (await activityOf(invoice.id)).filter(
      ({ action }) => action === "invoice.payment_removed",
    );
    expect(removed).toHaveLength(1);
  });

  it("keeps the payment and the balance when the transaction rolls back", async () => {
    const invoice = await insertOpen();
    const paymentId = await recordId(invoice.id, 204250);
    const before = await reload(invoice.id);
    failAfterRecording();

    expect((await removePayment(invoice.id, paymentId)).status).toBe(500);

    expect(await reload(invoice.id)).toEqual(before);
    expect(await paymentsOf(invoice.id)).toHaveLength(1);
    expect(await activityOf(invoice.id)).toHaveLength(1);
  });

  it("keeps amountPaid equal to the sum of the payments after every call", async () => {
    const invoice = await insertOpen();
    const expectBalanced = async () => {
      const row = await reload(invoice.id);
      const paid = (await paymentsOf(invoice.id)).reduce((sum, { amount }) => sum + amount, 0);
      expect(row).toMatchObject({ amountPaid: paid, amountDue: invoice.total - paid });
    };

    const first = await recordId(invoice.id, 100000);
    await expectBalanced();
    expect((await recordPayment(invoice.id, { amount: 104251 })).status).toBe(422);
    await expectBalanced();
    await recordId(invoice.id, 104250);
    await expectBalanced();
    await removePayment(invoice.id, first).expect(204);
    await expectBalanced();
    await removePayment(invoice.id, first).expect(404);
    await expectBalanced();
    await recordId(invoice.id, 1);
    await expectBalanced();
  });
});

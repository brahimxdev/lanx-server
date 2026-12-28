import { randomUUID } from "node:crypto";
import { type INestApplication, Logger } from "@nestjs/common";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityRecorder, activityEvents } from "@/core/activity/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import { InvoicesRepository } from "@/modules/invoices/invoices.repository.js";
import { invoices } from "@/modules/invoices/invoices.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
import { insertClient } from "../../../../test/factories/clients.js";
import {
  insertInvoice,
  insertOpenInvoice,
  insertPaidInvoice,
  insertVoidInvoice,
} from "../../../../test/factories/invoices.js";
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
import { payments } from "../payments.tables.js";

// TRD §9 rows 17, 22, 25, 26
describe("Record a payment", () => {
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

  it("records a partial payment, then the rest: open, then paid with that payment's paidAt", async () => {
    const invoice = await insertOpen();

    const partial = await recordPayment(invoice.id, {
      amount: 50000,
      reference: "  TRF-8841  ",
      note: "  ",
    });

    expect(partial.status).toBe(201);
    expect(partial.body).toEqual({
      payment: {
        id: expect.any(String),
        invoiceId: invoice.id,
        provider: "manual",
        method: "bank_transfer",
        amount: 50000,
        currency: "USD",
        paidAt: "2026-12-30T12:00:00.000Z",
        reference: "TRF-8841",
        note: null,
        createdAt: expect.any(String),
      },
      invoice: {
        id: invoice.id,
        status: "open",
        amountPaid: 50000,
        amountDue: 154250,
        paidAt: null,
      },
    });

    const rest = await recordPayment(invoice.id, {
      amount: 154250,
      method: "cash",
      paidAt: "2026-12-29T08:00:00.000Z",
    });

    expect(rest.status).toBe(201);
    expect(rest.body.invoice).toEqual({
      id: invoice.id,
      status: "paid",
      amountPaid: 204250,
      amountDue: 0,
      paidAt: "2026-12-29T08:00:00.000Z",
    });
    expect(await reload(invoice.id)).toMatchObject({ status: "paid", amountPaid: 204250 });
    expect(await activityOf(invoice.id)).toEqual([
      expect.objectContaining({
        action: "invoice.payment_recorded",
        actor: "owner",
        data: { paymentId: partial.body.payment.id, amount: 50000, method: "bank_transfer" },
      }),
      expect.objectContaining({
        action: "invoice.payment_recorded",
        data: { paymentId: rest.body.payment.id, amount: 154250, method: "cash" },
      }),
    ]);
  });

  it("copies the invoice's currency and accepts a date before it was sent", async () => {
    const invoice = await insertOpen({ currency: "KWD" });

    const res = await recordPayment(invoice.id, { paidAt: "2020-01-01T00:00:00Z" });

    expect(res.status).toBe(201);
    expect(res.body.payment).toMatchObject({ currency: "KWD", paidAt: "2020-01-01T00:00:00.000Z" });
  });

  // §9 row 26
  it("refuses more than what is due: 422 with amountDue, nothing stored", async () => {
    const invoice = await insertOpen({ amountPaid: 50000, amountDue: 154250 });

    const res = await recordPayment(invoice.id, { amount: 154251 });

    expectProblem(res, "INVOICE_AMOUNT_DUE_EXCEEDED", 422);
    expect(res.body.amountDue).toBe(154250);
    expect(await reload(invoice.id)).toEqual(invoice);
    expect(await paymentsOf(invoice.id)).toEqual([]);
    expect(await activityOf(invoice.id)).toEqual([]);
  });

  // §9 row 26
  it("refuses a date in the future at paidAt, but accepts now", async () => {
    const invoice = await insertOpen();

    const future = await recordPayment(invoice.id, { paidAt: "2026-12-31T09:00:00.001Z" });

    expectProblem(future, "VALIDATION_FAILED", 422);
    expect(future.body.errors).toEqual([expect.objectContaining({ path: "paidAt" })]);
    expect(await paymentsOf(invoice.id)).toEqual([]);
    expect((await recordPayment(invoice.id, { paidAt: "2026-12-31T09:00:00.000Z" })).status).toBe(
      201,
    );
  });

  // §9 row 22
  it.each([
    ["draft", insertInvoice],
    ["paid", insertPaidInvoice],
    ["void", insertVoidInvoice],
  ] as const)("refuses a %s invoice: 409 INVOICE_INVALID_STATE", async (_status, insert) => {
    const { invoice } = await insert(db, ownerA.id, clientA.id);

    expectProblem(await recordPayment(invoice.id), "INVOICE_INVALID_STATE", 409);
    expect(await reload(invoice.id)).toEqual(invoice);
    expect(await paymentsOf(invoice.id)).toEqual([]);
  });

  it.each([
    ["a zero amount", { amount: 0 }],
    ["a fractional amount", { amount: 1.5 }],
    ["an unknown method", { method: "crypto" }],
    ["a date without a time", { paidAt: "2026-12-30" }],
    ["year 0000", { paidAt: "0000-01-01T00:00:00Z" }],
    ["a long reference", { reference: "x".repeat(201) }],
    ["a long note", { note: "x".repeat(1001) }],
    ["an unknown field", { provider: "bachs" }],
  ])("refuses %s: 422 VALIDATION_FAILED", async (_label, body) => {
    const invoice = await insertOpen();

    expectProblem(await recordPayment(invoice.id, body), "VALIDATION_FAILED", 422);
    expect(await paymentsOf(invoice.id)).toEqual([]);
  });

  it("answers 404 NOT_FOUND for an unknown invoice", async () => {
    expectProblem(await recordPayment(randomUUID()), "NOT_FOUND", 404);
  });

  // §9 row 17
  it("needs a key, and replays the first answer for the same one", async () => {
    const invoice = await insertOpen();
    expectProblem(await recordPayment(invoice.id, {}, null), "IDEMPOTENCY_KEY_REQUIRED", 400);
    const key = randomUUID();

    const first = await recordPayment(invoice.id, {}, key);
    const second = await recordPayment(invoice.id, {}, key);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.headers["idempotent-replayed"]).toBe("true");
    expect(second.body).toEqual(first.body);
    expect(await paymentsOf(invoice.id)).toHaveLength(1);
    expect((await reload(invoice.id))?.amountPaid).toBe(50000);
  });

  it("stores nothing when the transaction rolls back", async () => {
    const invoice = await insertOpen();
    failAfterRecording();

    expect((await recordPayment(invoice.id)).status).toBe(500);

    expect(await reload(invoice.id)).toEqual(invoice);
    expect(await paymentsOf(invoice.id)).toEqual([]);
    expect(await activityOf(invoice.id)).toEqual([]);
  });

  // §9 row 25
  it.each([
    ["both apply when they fit", 102125, [201, 201], "paid", 204250],
    ["the second is refused when they don't", 150000, [201, 422], "open", 150000],
  ] as const)("two payments race: %s", async (_label, amount, statuses, status, amountPaid) => {
    const invoice = await insertOpen();
    const lock = vi.spyOn(app.get(InvoicesRepository, { strict: false }), "lockForOwner");

    const { responses } = await db.transaction(async (tx) => {
      await tx.select().from(invoices).where(eq(invoices.id, invoice.id)).for("update");
      const both = Promise.all([
        recordPayment(invoice.id, { amount }),
        recordPayment(invoice.id, { amount }),
      ]);
      await vi.waitFor(() => expect(lock).toHaveBeenCalledTimes(2));
      return { responses: both };
    });

    expect((await responses).map((res) => res.status).sort((a, b) => a - b)).toEqual(statuses);
    expect(await reload(invoice.id)).toMatchObject({ status, amountPaid });
    expect(await paymentsOf(invoice.id)).toHaveLength(amountPaid / amount);
  });
});

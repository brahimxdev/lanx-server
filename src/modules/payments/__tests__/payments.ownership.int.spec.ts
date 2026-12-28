import { randomUUID } from "node:crypto";
import { type INestApplication } from "@nestjs/common";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { activityEvents } from "@/core/activity/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import { invoices } from "@/modules/invoices/invoices.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertOpenInvoice } from "../../../../test/factories/invoices.js";
import { insertPayment } from "../../../../test/factories/payments.js";
import { insertVerifiedUser } from "../../../../test/factories/users.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import { expectOwnerIsolation, type OwnedRoute } from "../../../../test/helpers/ownership.js";
import { createPaymentsTestApp } from "../../../../test/helpers/payments-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";
import { payments } from "../payments.tables.js";

// TRD §9 row 39
describe("Payment ownership isolation", () => {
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

  const http = () => request(app.getHttpServer());
  const reload = async (id: string) => {
    const [row] = await db.select().from(invoices).where(eq(invoices.id, id));
    return row;
  };
  const paymentsOf = (id: string) => db.select().from(payments).where(eq(payments.invoiceId, id));
  const activityOf = (id: string) =>
    db.select().from(activityEvents).where(eq(activityEvents.subjectId, id));
  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };
  const insertOpen = async (overrides: Parameters<typeof insertOpenInvoice>[3] = {}) =>
    (await insertOpenInvoice(db, ownerA.id, clientA.id, overrides)).invoice;
  const removePayment = (id: string, paymentId: string) =>
    http().delete(`/invoices/${id}/payments/${paymentId}`).set(authHeader(tokenA));
  const paymentRoutes = (paymentId: string): readonly OwnedRoute[] => [
    { method: "get", path: (id) => `/invoices/${id}/payments` },
    {
      method: "post",
      path: (id) => `/invoices/${id}/payments`,
      headers: { "Idempotency-Key": randomUUID() },
      body: { amount: 1, method: "cash", paidAt: "2026-12-30T12:00:00.000Z" },
    },
    { method: "delete", path: (id) => `/invoices/${id}/payments/${paymentId}` },
  ];

  it("answers 404 NOT_FOUND to B on every route, and changes nothing", async () => {
    const ownerB = await insertVerifiedUser(db);
    const invoice = await insertOpen({ amountPaid: 50000, amountDue: 154250 });
    const payment = await insertPayment(db, invoice);

    await expectOwnerIsolation(
      app,
      await issueAccessToken(app, ownerB.id),
      invoice.id,
      paymentRoutes(payment.id),
    );

    expect(await reload(invoice.id)).toEqual(invoice);
    expect(await paymentsOf(invoice.id)).toEqual([payment]);
    expect(await activityOf(invoice.id)).toEqual([]);
  });

  it("answers 404 for a payment of another invoice of the same owner", async () => {
    const paid = { amountPaid: 50000, amountDue: 154250 };
    const invoice = await insertOpen(paid);
    const other = await insertOpen(paid);
    const payment = await insertPayment(db, invoice);
    await insertPayment(db, other);

    expectProblem(await removePayment(other.id, payment.id), "NOT_FOUND", 404);

    expect(await reload(invoice.id)).toEqual(invoice);
    expect(await reload(other.id)).toEqual(other);
    expect(await paymentsOf(invoice.id)).toEqual([payment]);
  });
});

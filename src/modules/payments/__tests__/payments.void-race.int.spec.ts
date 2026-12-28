import { randomUUID } from "node:crypto";
import { type INestApplication } from "@nestjs/common";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import { InvoicesRepository } from "@/modules/invoices/invoices.repository.js";
import { invoices } from "@/modules/invoices/invoices.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertOpenInvoice } from "../../../../test/factories/invoices.js";
import { insertPayment } from "../../../../test/factories/payments.js";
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

// TRD §9 rows 23, 24
describe("Void against payments", () => {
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
  const voidInvoice = (id: string) =>
    http().post(`/invoices/${id}/void`).set(authHeader(tokenA)).send({});

  // Holds the invoice while both requests queue for its lock, in the given order.
  const race = async (
    invoiceId: string,
    requests: readonly (() => Promise<request.Response>)[],
  ): Promise<request.Response[]> => {
    const lock = vi.spyOn(app.get(InvoicesRepository, { strict: false }), "lockForOwner");
    const { responses } = await db.transaction(async (tx) => {
      await tx.select().from(invoices).where(eq(invoices.id, invoiceId)).for("update");
      const started: Promise<request.Response>[] = [];
      for (const [i, send] of requests.entries()) {
        started.push(send());
        await vi.waitFor(() => expect(lock).toHaveBeenCalledTimes(i + 1));
      }
      return { responses: Promise.all(started) };
    });
    return responses;
  };

  // §9 row 23
  it("void first: the payment gets 409 INVOICE_INVALID_STATE", async () => {
    const invoice = await insertOpen();

    const [voided, paid] = await race(invoice.id, [
      async () => voidInvoice(invoice.id),
      async () => recordPayment(invoice.id),
    ]);

    expect(voided?.status).toBe(200);
    expect(paid?.status).toBe(409);
    expect(paid?.body.errorCode).toBe("INVOICE_INVALID_STATE");
    expect(await reload(invoice.id)).toMatchObject({ status: "void", amountPaid: 0 });
    expect(await paymentsOf(invoice.id)).toEqual([]);
  });

  // §9 row 23
  it("payment first: the void gets 409 INVOICE_HAS_PAYMENTS", async () => {
    const invoice = await insertOpen();

    const [paid, voided] = await race(invoice.id, [
      async () => recordPayment(invoice.id),
      async () => voidInvoice(invoice.id),
    ]);

    expect(paid?.status).toBe(201);
    expect(voided?.status).toBe(409);
    expect(voided?.body.errorCode).toBe("INVOICE_HAS_PAYMENTS");
    expect(await reload(invoice.id)).toMatchObject({ status: "open", amountPaid: 50000 });
    expect(await paymentsOf(invoice.id)).toHaveLength(1);
  });

  // §9 row 24
  it.each([
    ["the removal is first", true, 200, "void"],
    ["the void is first", false, 409, "open"],
  ] as const)(
    "void against removing the last payment, when %s",
    async (_label, removeFirst, voidStatus, status) => {
      const invoice = await insertOpen({ amountPaid: 50000, amountDue: 154250 });
      const payment = await insertPayment(db, invoice);
      const remove = async () => removePayment(invoice.id, payment.id);
      const cancel = async () => voidInvoice(invoice.id);

      const responses = await race(invoice.id, removeFirst ? [remove, cancel] : [cancel, remove]);

      expect(responses.map((res) => res.status)).toEqual(
        removeFirst ? [204, voidStatus] : [voidStatus, 204],
      );
      expect(await reload(invoice.id)).toMatchObject({ status, amountPaid: 0 });
      expect(await paymentsOf(invoice.id)).toEqual([]);
    },
  );
});

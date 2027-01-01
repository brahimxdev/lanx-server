import type { INestApplication } from "@nestjs/common";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { NewInvoiceRow } from "@/modules/invoices/invoices.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
import {
  insertOpenInvoice,
  insertPaidInvoice,
  insertVoidInvoice,
} from "../../../../test/factories/invoices.js";
import { insertPaymentAccount } from "../../../../test/factories/payments.js";
import { insertVerifiedUser } from "../../../../test/factories/users.js";
import type { FakePaymentsGateway } from "../../../../test/fakes/payments-gateway.js";
import { createPaymentsTestApp } from "../../../../test/helpers/payments-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";

const USD_READY = { usd_card_payments: "active", crypto_payments: "active" };

// TRD §9 rows 5, 10
describe("GET /public/invoices/:token/payment-options", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let gateway: FakePaymentsGateway;
  let ownerId: string;
  let clientId: string;

  beforeAll(async () => {
    db = connectTestDatabase();
    redis = connectTestRedis();
    ({ app, gateway } = await createPaymentsTestApp(db));
  });

  afterAll(async () => {
    await app.close();
    await redis.quit();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    await flushTestRedis(redis);
    gateway.calls.length = 0;
    ownerId = (await insertVerifiedUser(db)).id;
    clientId = (await insertClient(db, ownerId)).id;
  });

  const options = (token: string) =>
    request(app.getHttpServer()).get(`/public/invoices/${token}/payment-options`);
  const insertOpen = (overrides: Partial<NewInvoiceRow> = {}) =>
    insertOpenInvoice(db, ownerId, clientId, { currency: "USD", ...overrides });

  it("answers exactly the public fields, no-store, without calling Bachs", async () => {
    await insertPaymentAccount(db, ownerId, { capabilities: USD_READY });
    const { invoice, token } = await insertOpen();

    const res = await options(token);

    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body).toEqual({
      payable: true,
      amountDue: invoice.amountDue,
      currency: "USD",
      methods: ["card", "crypto"],
    });
    expect(gateway.calls).toEqual([]);
  });

  it("offers only methods whose capability is active", async () => {
    await insertPaymentAccount(db, ownerId, {
      capabilities: { usd_card_payments: "active", crypto_payments: "pending" },
    });
    const { token } = await insertOpen();

    expect((await options(token)).body.methods).toEqual(["card"]);
  });

  // §9 row 5
  it.each<[string, () => Promise<unknown>]>([
    ["there is no account", async () => undefined],
    [
      "Bachs hasn't created the account",
      () => insertPaymentAccount(db, ownerId, { providerAccountId: null, capabilities: USD_READY }),
    ],
    ["no capability is active", () => insertPaymentAccount(db, ownerId)],
    [
      "the currency isn't collectable",
      () => insertPaymentAccount(db, ownerId, { capabilities: { ngn_card_payments: "active" } }),
    ],
  ])("isn't payable, and doesn't say why, when %s", async (_, arrange) => {
    await arrange();
    const { invoice, token } = await insertOpen();

    const res = await options(token);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      payable: false,
      amountDue: invoice.amountDue,
      currency: "USD",
      methods: [],
    });
  });

  it("isn't payable once the invoice is paid", async () => {
    await insertPaymentAccount(db, ownerId, { capabilities: USD_READY });
    const { token } = await insertPaidInvoice(db, ownerId, clientId, { currency: "USD" });

    const res = await options(token);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ payable: false, amountDue: 0, currency: "USD", methods: [] });
  });

  // §9 row 10
  it.each([
    ["malformed", "nope"],
    ["unknown", "A".repeat(43)],
  ])("answers 404 for a %s token", async (_, token) => {
    const res = await options(token);
    expect(res.status).toBe(404);
    expect(res.body.errorCode).toBe("NOT_FOUND");
  });

  // §9 row 10
  it("answers 410 for a void invoice's link", async () => {
    const { token } = await insertVoidInvoice(db, ownerId, clientId);
    const res = await options(token);
    expect(res.status).toBe(410);
    expect(res.body.errorCode).toBe("PUBLIC_LINK_INACTIVE");
  });
});

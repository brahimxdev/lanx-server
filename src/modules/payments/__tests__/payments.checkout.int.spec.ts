import { randomUUID } from "node:crypto";
import { type INestApplication, Logger } from "@nestjs/common";
import { asc, eq, sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BachsOutcomeUnknownError,
  BachsRequestRefusedError,
  BachsUnavailableError,
} from "@/core/bachs/index.js";
import { applyRateBps } from "@/core/money/index.js";
import { idempotencyKeys } from "@/core/idempotency/idempotency.tables.js";
import { type InvoiceRow, invoices } from "@/modules/invoices/invoices.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
import {
  insertOpenInvoice,
  insertPaidInvoice,
  insertVoidInvoice,
} from "../../../../test/factories/invoices.js";
import { insertPaymentAccount } from "../../../../test/factories/payments.js";
import { insertVerifiedUser } from "../../../../test/factories/users.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
import type { FakePaymentsGateway } from "../../../../test/fakes/payments-gateway.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import {
  createPaymentsTestApp,
  type PaymentsTestApp,
} from "../../../../test/helpers/payments-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";
import { type PaymentAccountRow, paymentCheckouts } from "../payments.tables.js";

const NOW = new Date("2027-01-04T10:00:00.000Z");
const MINUTE = 60_000;
const USD_READY = { usd_card_payments: "active", crypto_payments: "active" };
const operation = "POST /v1/checkout-sessions";
const unknownOutcome = () => new BachsOutcomeUnknownError({ operation });
const refused = (errorCode: string, status = 400) =>
  new BachsRequestRefusedError({ operation, status, errorCode });

// TRD §9 rows 5–11, 19
describe("POST /public/invoices/:token/checkout", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let clock: FakeClock;
  let gateway: FakePaymentsGateway;
  let config: PaymentsTestApp["config"];
  let ownerId: string;
  let clientId: string;
  let account: PaymentAccountRow;
  let invoice: InvoiceRow;
  let token: string;

  beforeAll(async () => {
    db = connectTestDatabase();
    redis = connectTestRedis();
    ({ app, clock, gateway, config } = await createPaymentsTestApp(db));
  });

  afterAll(async () => {
    await app.close();
    await redis.quit();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    await flushTestRedis(redis);
    clock.set(NOW);
    gateway.now = NOW;
    gateway.calls.length = 0;
    config.platformFeeBps = 0;
    ownerId = (await insertVerifiedUser(db, { timezone: "UTC" })).id;
    clientId = (await insertClient(db, ownerId)).id;
    account = await insertPaymentAccount(db, ownerId, { capabilities: USD_READY });
    gateway.setAccount({
      id: account.providerAccountId ?? "",
      capabilities: USD_READY,
      requirementsDue: false,
    });
    ({ invoice, token } = await insertOpenInvoice(db, ownerId, clientId, { currency: "USD" }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const pay = (key: string | null = randomUUID(), as = token) => {
    const req = request(app.getHttpServer()).post(`/public/invoices/${as}/checkout`);
    return key === null ? req : req.set("Idempotency-Key", key);
  };
  const rows = () => db.select().from(paymentCheckouts).orderBy(asc(paymentCheckouts.attempt));
  const sessions = () => gateway.callsTo("createCheckoutSession").map(({ args }) => args);
  const reloadInvoice = async () =>
    (await db.select().from(invoices).where(eq(invoices.id, invoice.id)))[0];
  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ errorCode, statusCode });
  };
  const failTwice = () => {
    gateway.failNext("createCheckoutSession", unknownOutcome());
    gateway.failNext("createCheckoutSession", unknownOutcome());
  };

  it("opens a session on the freelancer's account and answers exactly url and expiresAt", async () => {
    const res = await pay();

    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    const [row] = await rows();
    expect(res.body).toEqual({ url: row?.url, expiresAt: "2027-01-04T11:00:00.000Z" });
    expect(row).toMatchObject({
      ownerId,
      invoiceId: invoice.id,
      paymentAccountId: account.id,
      attempt: 1,
      reference: `lanx-inv-${invoice.id}-1`,
      status: "open",
      amount: invoice.amountDue,
      currency: "USD",
      platformFee: 0,
      nextCheckAt: new Date(NOW.getTime() + 15 * MINUTE),
    });
    expect(sessions()).toEqual([
      [
        account.providerAccountId,
        expect.objectContaining({
          amount: invoice.amountDue,
          platformFee: 0,
          paymentMethodTypes: ["USD_CARD", "CRYPTO"],
          customer: {
            email: invoice.clientSnapshot?.email,
            name: invoice.clientSnapshot?.displayName,
          },
          successUrl: expect.stringMatching(new RegExp(`/p/invoices/${token}\\?paid=1$`)),
          cancelUrl: expect.stringMatching(new RegExp(`/p/invoices/${token}$`)),
        }),
        `checkout-${invoice.id}-1`,
      ],
    ]);
  });

  it("sends the configured platform fee and keeps it on the row", async () => {
    config.platformFeeBps = 100;
    await pay().expect(200);

    const fee = applyRateBps(invoice.amountDue, 100);
    expect(fee).toBeGreaterThan(0);
    expect((await rows())[0]?.platformFee).toBe(fee);
    expect(sessions()[0]?.[1]).toMatchObject({ platformFee: fee });
  });

  // §9 row 19
  it("changes nothing on the invoice", async () => {
    const before = await reloadInvoice();
    await pay().expect(200);
    expect(await reloadInvoice()).toEqual(before);
  });

  // §9 row 5
  it("answers 409 PAYMENT_UNAVAILABLE for a currency the account can't collect", async () => {
    const other = await insertOpenInvoice(db, ownerId, clientId, { currency: "NGN" });
    expectProblem(await pay(randomUUID(), other.token), "PAYMENT_UNAVAILABLE", 409);
    expect(await rows()).toEqual([]);
    expect(sessions()).toEqual([]);
  });

  it("answers 409 PAYMENT_UNAVAILABLE for a paid invoice", async () => {
    const paid = await insertPaidInvoice(db, ownerId, clientId, { currency: "USD" });
    expectProblem(await pay(randomUUID(), paid.token), "PAYMENT_UNAVAILABLE", 409);
  });

  // §9 row 10
  it("answers 404 for an unknown token and 410 for a void invoice's", async () => {
    const voided = await insertVoidInvoice(db, ownerId, clientId);
    expectProblem(await pay(randomUUID(), "A".repeat(43)), "NOT_FOUND", 404);
    expectProblem(await pay(randomUUID(), voided.token), "PUBLIC_LINK_INACTIVE", 410);
  });

  // §9 row 6
  it("creates one session for clicks that race", async () => {
    const responses = await Promise.all([pay(), pay(), pay(), pay()]);

    const [row, ...others] = await rows();
    expect(others).toEqual([]);
    expect(sessions()).toHaveLength(1);
    expect(responses.filter(({ status }) => status === 200)).not.toHaveLength(0);
    for (const res of responses) {
      if (res.status === 200) expect(res.body.url).toBe(row?.url);
      else expectProblem(res, "PAYMENT_CHECKOUT_IN_PROGRESS", 409);
    }
  });

  // §9 row 6
  it("answers 409 with Retry-After while another request creates the session", async () => {
    const create = gateway.createCheckoutSession.bind(gateway);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const spy = vi
      .spyOn(gateway, "createCheckoutSession")
      .mockImplementationOnce(async (...args) => {
        await held;
        return create(...args);
      });
    const first = pay().then((res) => res);
    await vi.waitFor(() => expect(spy).toHaveBeenCalledOnce());

    const second = await pay();
    release();

    expectProblem(second, "PAYMENT_CHECKOUT_IN_PROGRESS", 409);
    expect(second.headers["retry-after"]).toBe("5");
    expect((await first).status).toBe(200);
  });

  // §9 row 7
  it("requires an Idempotency-Key and replays the first answer", async () => {
    expectProblem(await pay(null), "IDEMPOTENCY_KEY_REQUIRED", 400);

    const key = randomUUID();
    const first = await pay(key).expect(200);
    const replay = await pay(key).expect(200);

    expect(replay.headers["idempotent-replayed"]).toBe("true");
    expect(replay.body).toEqual(first.body);
    expect(sessions()).toHaveLength(1);
  });

  // §9 row 8
  it("retries an unknown outcome once, with the same key and body", async () => {
    gateway.failNext("createCheckoutSession", unknownOutcome(), { afterEffect: true });

    await pay().expect(200);

    const [first, second, ...rest] = sessions();
    expect(rest).toEqual([]);
    expect(second).toEqual(first);
    expect(await rows()).toMatchObject([{ attempt: 1, status: "open" }]);
  });

  // §9 row 8
  it("answers 503 when it stays unknown, then lets a later click take the checkout over", async () => {
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    failTwice();

    expectProblem(await pay(), "SERVICE_UNAVAILABLE", 503);
    expect(await rows()).toMatchObject([{ status: "creating", url: null }]);
    expect(sessions()).toHaveLength(2);

    clock.advance(MINUTE - 1);
    expectProblem(await pay(), "PAYMENT_CHECKOUT_IN_PROGRESS", 409);

    clock.advance(1);
    await pay().expect(200);
    const calls = sessions();
    expect(calls).toHaveLength(3);
    expect(calls[2]).toEqual(calls[0]);
    expect(await rows()).toMatchObject([{ attempt: 1, status: "open" }]);
  });

  it("lets only one click take a checkout over", async () => {
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    failTwice();
    await pay();
    clock.advance(MINUTE);
    failTwice();
    expectProblem(await pay(), "SERVICE_UNAVAILABLE", 503);

    expectProblem(await pay(), "PAYMENT_CHECKOUT_IN_PROGRESS", 409);
  });

  it("doesn't retry when Bachs is unavailable", async () => {
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    gateway.failNext(
      "createCheckoutSession",
      new BachsUnavailableError({ operation, status: 429, retryAfterSeconds: 7 }),
    );
    const res = await pay();
    expectProblem(res, "SERVICE_UNAVAILABLE", 503);
    expect(res.headers["retry-after"]).toBe("7");
    expect(sessions()).toHaveLength(1);
  });

  // §9 row 9
  it("reuses the URL for the same amount, and makes a new one after a partial payment", async () => {
    const first = await pay().expect(200);
    const again = await pay().expect(200);
    expect(again.body).toEqual(first.body);

    await request(app.getHttpServer())
      .post(`/invoices/${invoice.id}/payments`)
      .set(authHeader(await issueAccessToken(app, ownerId)))
      .set("Idempotency-Key", randomUUID())
      .send({ amount: 1000, method: "cash", paidAt: "2027-01-04T09:00:00.000Z" })
      .expect(201);
    const after = await pay().expect(200);

    expect(after.body.url).not.toBe(first.body.url);
    expect(await rows()).toMatchObject([
      { attempt: 1, status: "open", amount: invoice.amountDue },
      { attempt: 2, status: "open", amount: invoice.amountDue - 1000 },
    ]);
  });

  it("makes a new checkout when the open one is about to expire", async () => {
    const first = await pay().expect(200);
    clock.advance(56 * MINUTE);
    const second = await pay().expect(200);
    expect(second.body.url).not.toBe(first.body.url);
  });

  // §9 row 11
  it.each([
    ["VALIDATION_ERROR", 50],
    ["DEPOSIT_LIMIT_EXCEEDED", 900_000],
  ])("answers 422 when Bachs refuses the amount with %s", async (errorCode, total) => {
    const amounts = { subtotal: total, discount: 0, tax: 0, total, amountDue: total };
    const odd = await insertOpenInvoice(db, ownerId, clientId, { currency: "USD", ...amounts });
    gateway.failNext("createCheckoutSession", refused(errorCode));

    expectProblem(await pay(randomUUID(), odd.token), "PAYMENT_AMOUNT_UNSUPPORTED", 422);
    expect(await rows()).toMatchObject([{ status: "failed", nextCheckAt: null }]);
  });

  it("answers 409 for any other refusal, logs its code, and starts over on the next click", async () => {
    const log = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    gateway.failNext("createCheckoutSession", refused("ACCOUNT_NOT_ACTIVATED"));

    expectProblem(await pay(), "PAYMENT_UNAVAILABLE", 409);
    expect(log).toHaveBeenCalledWith(
      "Bachs refused to create a checkout",
      expect.objectContaining({ invoiceId: invoice.id, errorCode: "ACCOUNT_NOT_ACTIVATED" }),
    );

    await pay().expect(200);
    expect(await rows()).toMatchObject([
      { attempt: 1, status: "failed" },
      { attempt: 2, status: "open" },
    ]);
  });

  it("keeps the token out of the stored idempotency key", async () => {
    await pay().expect(200);
    const keys = await db.select({ key: idempotencyKeys.key }).from(idempotencyKeys);
    expect(keys).toHaveLength(1);
    expect(keys[0]?.key).not.toContain(token);
  });

  it("logs neither the URL nor the token, even when storing them fails", async () => {
    const logged: string[] = [];
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        logged.push(
          ...args.map((arg) =>
            arg instanceof Error ? `${arg.message} ${arg.stack}` : JSON.stringify(arg),
          ),
        );
      });
    }
    const refuseWrites = (table: string, condition: string) =>
      db.execute(
        sql.raw(`ALTER TABLE ${table} ADD CONSTRAINT test_refuse CHECK (${condition}) NOT VALID`),
      );
    const allowWrites = (table: string) =>
      db.execute(sql.raw(`ALTER TABLE ${table} DROP CONSTRAINT test_refuse`));

    await refuseWrites("payment_checkouts", "url IS NULL");
    try {
      expect((await pay()).status).toBe(500);
    } finally {
      await allowWrites("payment_checkouts");
    }

    clock.advance(MINUTE);
    await refuseWrites("idempotency_keys", "response IS NULL");
    try {
      await pay().expect(200);
    } finally {
      await allowWrites("idempotency_keys");
    }

    const output = logged.join("\n");
    expect(output).toContain("Checkout opened");
    expect(output).toContain("Failed query");
    expect(output).toContain("Idempotency store failed");
    expect(output).not.toContain("checkout.bachs.test");
    expect(output).not.toContain(token);
  });
});

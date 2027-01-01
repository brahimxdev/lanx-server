import { type INestApplication, Logger } from "@nestjs/common";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BachsOutcomeUnknownError,
  BachsRequestRefusedError,
  BachsUnavailableError,
} from "@/core/bachs/index.js";

import {
  insertBusinessProfile,
  insertUser,
  insertVerifiedUser,
} from "../../../../test/factories/users.js";
import { insertPaymentAccount } from "../../../../test/factories/payments.js";
import type { FakePaymentsGateway } from "../../../../test/fakes/payments-gateway.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import { createPaymentsTestApp } from "../../../../test/helpers/payments-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";
import { paymentAccounts } from "../payments.tables.js";

const PATH = "/payments/account/onboarding";
const INPUT = { country: "NG", entityType: "individual" };
const operation = "POST /v1/accounts";
const refused = (errorCode: string) =>
  new BachsRequestRefusedError({ operation, status: 400, errorCode });

// TRD §9 rows 1–4
describe("POST /payments/account/onboarding", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let gateway: FakePaymentsGateway;
  let ownerId: string;
  let email: string;
  let token: string;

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
    ({ id: ownerId, email } = await insertVerifiedUser(db));
    token = await issueAccessToken(app, ownerId);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const start = (body: object = INPUT, as = token) =>
    request(app.getHttpServer()).post(PATH).set(authHeader(as)).send(body);
  const rows = () => db.select().from(paymentAccounts);
  const createKeys = () => gateway.callsTo("createAccount").map(({ args }) => args[1]);
  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };
  const errorPaths = (res: request.Response) =>
    (res.body as { errors: { path: string }[] }).errors.map(({ path }) => path);

  it("creates the account and returns a link that isn't cached", async () => {
    await insertBusinessProfile(db, ownerId, { businessName: "Ada Studio", country: "GB" });

    const res = await start();

    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body).toEqual({
      url: expect.stringMatching(/^https:\/\/connect\.bachs\.test\//) as string,
      expiresAt: "2026-01-01T00:05:00.000Z",
    });
    const [row] = await rows();
    expect(row).toMatchObject({ ownerId, country: "NG", entityType: "individual" });
    expect(gateway.callsTo("createAccount")).toEqual([
      {
        method: "createAccount",
        args: [
          {
            contactEmail: email,
            displayName: "Ada Studio",
            country: "NG",
            entityType: "individual",
            capabilities: [
              "usd_card_payments",
              "crypto_payments",
              "ngn_card_payments",
              "ngn_bank_transfer_payments",
            ],
            internationalPayouts: false,
          },
          `account-${row?.id}`,
        ],
      },
    ]);
    expect(gateway.callsTo("createAccountLink")[0]?.args).toEqual([
      row?.providerAccountId,
      {
        type: "onboarding",
        returnUrl: "https://app.example.test/settings/payments?onboarding=return",
        refreshUrl: "https://app.example.test/settings/payments?onboarding=refresh",
      },
    ]);
  });

  it("defaults to the country of the business profile", async () => {
    await insertBusinessProfile(db, ownerId, { country: "GH" });

    expect((await start({ entityType: "company" })).status).toBe(200);

    expect(await rows()).toMatchObject([{ country: "GH", entityType: "company" }]);
    expect(gateway.callsTo("createAccount")[0]?.args[0]).toMatchObject({
      country: "GH",
      internationalPayouts: true,
    });
  });

  it("returns a new link each time, ignoring later input, and logs none", async () => {
    const logs = (["log", "warn", "error", "debug", "verbose"] as const).map((level) =>
      vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
    );

    const first = await start();
    const second = await start({ country: "GH", entityType: "company" });
    const third = await start({});

    const urls = [first, second, third].map((res) => (res.body as { url: string }).url);
    expect(new Set(urls).size).toBe(3);
    expect(gateway.callsTo("createAccount")).toHaveLength(1);
    expect(await rows()).toMatchObject([{ country: "NG", entityType: "individual" }]);
    const logged = JSON.stringify(logs.flatMap((spy) => spy.mock.calls));
    expect(logged).toContain("Payment account created");
    expect(logged).not.toContain("connect.bachs.test");
    expect(logged).not.toContain(email);
  });

  it("asks an account that was ready for an onboarding link too", async () => {
    gateway.setAccount({ id: "acct_ready", capabilities: {}, requirementsDue: false });
    await insertPaymentAccount(db, ownerId, {
      providerAccountId: "acct_ready",
      collectionReadyAt: new Date(),
    });

    expect((await start({})).status).toBe(200);
    expect(gateway.callsTo("createAccountLink")[0]?.args[1]).toMatchObject({ type: "onboarding" });
  });

  it.each([
    ["a missing entity type", { country: "NG" }, ["entityType"]],
    ["a missing country", { entityType: "individual" }, ["country"]],
    ["both missing", {}, ["country", "entityType"]],
    ["an unknown country", { ...INPUT, country: "XX" }, ["country"]],
    ["an unknown entity type", { ...INPUT, entityType: "trust" }, ["entityType"]],
  ])("refuses %s", async (_, body, paths) => {
    const res = await start(body);

    expectProblem(res, "VALIDATION_FAILED", 422);
    expect(errorPaths(res)).toEqual(paths);
    expect(await rows()).toEqual([]);
    expect(gateway.calls).toEqual([]);
  });

  it("refuses an unknown field", async () => {
    expectProblem(await start({ ...INPUT, dashboard: "full" }), "VALIDATION_FAILED", 422);
  });

  it("refuses an owner whose email isn't verified", async () => {
    const unverified = await insertUser(db);

    const res = await start(INPUT, await issueAccessToken(app, unverified.id));

    expectProblem(res, "EMAIL_NOT_VERIFIED", 403);
    expect(await rows()).toEqual([]);
  });

  it("creates one account for two first calls at once", async () => {
    const original = gateway.createAccount.bind(gateway);
    let waiting = 0;
    let release = () => {};
    const bothWaiting = new Promise<void>((resolve) => (release = resolve));
    vi.spyOn(gateway, "createAccount").mockImplementation(async (...args) => {
      if (++waiting === 2) release();
      await bothWaiting;
      return original(...args);
    });

    const responses = await Promise.all([start(), start()]);

    expect(responses.map(({ status }) => status)).toEqual([200, 200]);
    const stored = await rows();
    expect(stored).toHaveLength(1);
    expect(new Set(createKeys())).toEqual(new Set([`account-${stored[0]?.id}`]));
    const linked = gateway.callsTo("createAccountLink").map(({ args }) => args[0]);
    expect(linked).toEqual([stored[0]?.providerAccountId, stored[0]?.providerAccountId]);
  });

  it.each([
    ["lost before Bachs acted", new BachsOutcomeUnknownError({ operation }), false],
    ["lost after Bachs acted", new BachsOutcomeUnknownError({ operation }), true],
    ["rate limited", new BachsUnavailableError({ operation, status: 429 }), false],
  ])("retries a creation that was %s with the same key", async (_, error, afterEffect) => {
    gateway.failNext("createAccount", error, { afterEffect });

    expectProblem(await start(), "SERVICE_UNAVAILABLE", 503);
    expect(await rows()).toMatchObject([{ providerAccountId: null }]);

    expect((await start({})).status).toBe(200);
    const [row] = await rows();
    expect(row?.providerAccountId).toMatch(/^acct_/);
    expect(createKeys()).toEqual([`account-${row?.id}`, `account-${row?.id}`]);
  });

  it("starts over with new input and a new key after a refusal", async () => {
    const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    gateway.failNext("createAccount", refused("unsupported_country"));

    expectProblem(await start(), "PAYMENT_ACCOUNT_REFUSED", 422);
    expect(await rows()).toEqual([]);
    expect(error).toHaveBeenCalledWith("Bachs refused to create the account", {
      ownerId,
      errorCode: "unsupported_country",
    });

    expect((await start({ country: "GH", entityType: "company" })).status).toBe(200);
    expect(await rows()).toMatchObject([{ country: "GH", entityType: "company" }]);
    expect(new Set(createKeys()).size).toBe(2);
  });

  it("uses the account another call stored when its own creation is refused", async () => {
    gateway.setAccount({ id: "acct_winner", capabilities: {}, requirementsDue: true });
    vi.spyOn(gateway, "createAccount").mockImplementation(async () => {
      await db.update(paymentAccounts).set({ providerAccountId: "acct_winner" });
      throw refused("IDEMPOTENCY_CONFLICT");
    });

    expect((await start()).status).toBe(200);
    expect(await rows()).toMatchObject([{ providerAccountId: "acct_winner" }]);
    expect(gateway.callsTo("createAccountLink")[0]?.args[0]).toBe("acct_winner");
  });

  it("answers 409 when Bachs refuses the link, and 503 when it is down", async () => {
    gateway.failNext("createAccountLink", refused("CONNECTED_ACCOUNT_REJECTED"));
    expectProblem(await start(), "CONFLICT", 409);

    gateway.failNext("createAccountLink", new BachsOutcomeUnknownError({ operation }));
    expectProblem(await start({}), "SERVICE_UNAVAILABLE", 503);
    expect(gateway.callsTo("createAccount")).toHaveLength(1);
  });

  it("stays in onboarding when the owner leaves halfway, and can go on", async () => {
    await start();

    const status = await request(app.getHttpServer())
      .post("/payments/account/refresh")
      .set(authHeader(token));
    expect(status.body).toMatchObject({ status: "onboarding", requirementsDue: true });
    expect((await start({})).status).toBe(200);
  });
});

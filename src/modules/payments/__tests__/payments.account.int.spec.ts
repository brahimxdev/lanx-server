import { type INestApplication, Logger } from "@nestjs/common";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BachsRequestRefusedError, BachsUnavailableError } from "@/core/bachs/index.js";

import { insertPaymentAccount } from "../../../../test/factories/payments.js";
import { insertVerifiedUser } from "../../../../test/factories/users.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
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
import { PaymentAccountsService } from "../payment-accounts.service.js";
import { type NewPaymentAccountRow, paymentAccounts } from "../payments.tables.js";

const ACCOUNT = "acct_1";
const NOW = new Date("2026-12-31T09:00:00.000Z");
const READY = new Date("2026-12-30T09:00:00.000Z");
const CARD = { usd_card_payments: "active" };

describe("Payment account status", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let clock: FakeClock;
  let gateway: FakePaymentsGateway;
  let ownerId: string;
  let token: string;

  beforeAll(async () => {
    db = connectTestDatabase();
    redis = connectTestRedis();
    ({ app, clock, gateway } = await createPaymentsTestApp(db));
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
    gateway.calls.length = 0;
    ownerId = (await insertVerifiedUser(db)).id;
    token = await issueAccessToken(app, ownerId);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const get = () => request(app.getHttpServer()).get("/payments/account").set(authHeader(token));
  const post = (action: "refresh" | "dashboard-link") =>
    request(app.getHttpServer()).post(`/payments/account/${action}`).set(authHeader(token));
  const connect = (overrides: Partial<NewPaymentAccountRow> = {}) =>
    insertPaymentAccount(db, ownerId, { providerAccountId: ACCOUNT, ...overrides });
  const atBachs = (capabilities: Record<string, string>, requirementsDue = false) =>
    gateway.setAccount({ id: ACCOUNT, capabilities, requirementsDue });
  const stored = async () => (await db.select().from(paymentAccounts))[0];
  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  describe("GET /payments/account", () => {
    it("is not_connected without an account", async () => {
      const res = await get();

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        status: "not_connected",
        country: null,
        entityType: null,
        collectableCurrencies: [],
        payoutsActive: false,
        requirementsDue: false,
        syncedAt: null,
      });
    });

    it.each<[string, Partial<NewPaymentAccountRow>, string[]]>([
      ["not_connected", { providerAccountId: null }, []],
      ["onboarding", { requirementsDue: true }, []],
      [
        "active",
        { capabilities: { ngn_card_payments: "active" }, collectionReadyAt: READY },
        ["NGN"],
      ],
      [
        "action_required",
        { capabilities: CARD, requirementsDue: true, collectionReadyAt: READY },
        ["USD", "GBP", "EUR", "CAD", "AUD"],
      ],
    ])("is %s", async (status, overrides, collectableCurrencies) => {
      await connect(overrides);

      expect((await get()).body).toMatchObject({ status, collectableCurrencies });
      expect(gateway.calls).toEqual([]);
    });
  });

  describe("POST /payments/account/refresh", () => {
    it("stores what Bachs says and returns it", async () => {
      await connect();
      atBachs({ ...CARD, payouts: "active", crypto_payments: "pending" });

      const res = await post("refresh");

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        status: "active",
        country: "NG",
        entityType: "individual",
        collectableCurrencies: ["USD", "GBP", "EUR", "CAD", "AUD"],
        payoutsActive: true,
        requirementsDue: false,
        syncedAt: NOW.toISOString(),
      });
      expect(await stored()).toMatchObject({ collectionReadyAt: NOW, syncedAt: NOW });
    });

    it("remembers when collection was first ready", async () => {
      await connect({ capabilities: CARD, collectionReadyAt: READY });

      atBachs({ usd_card_payments: "restricted" }, true);
      expect((await post("refresh")).body).toMatchObject({
        status: "action_required",
        collectableCurrencies: [],
      });
      atBachs(CARD);
      expect((await post("refresh")).body).toMatchObject({ status: "active" });
      expect((await stored())?.collectionReadyAt).toEqual(READY);
    });

    it("doesn't let an older read overwrite a newer one", async () => {
      await connect();
      const service = app.get(PaymentAccountsService, { strict: false });
      let answerOlder = () => {};
      const held = new Promise<void>((resolve) => (answerOlder = resolve));
      let olderStarted = () => {};
      const started = new Promise<void>((resolve) => (olderStarted = resolve));
      vi.spyOn(gateway, "getAccount").mockImplementationOnce(async () => {
        olderStarted();
        await held;
        return { id: ACCOUNT, capabilities: {}, requirementsDue: true };
      });
      atBachs(CARD);

      const older = service.sync(ACCOUNT);
      await started;
      clock.advance(1000);
      await service.sync(ACCOUNT);
      answerOlder();

      expect(await older).toMatchObject({ capabilities: CARD, requirementsDue: false });
      expect(await stored()).toMatchObject({
        capabilities: CARD,
        syncedAt: new Date(NOW.getTime() + 1000),
      });
    });

    it("ignores an account no owner has, without asking Bachs", async () => {
      const service = app.get(PaymentAccountsService, { strict: false });

      expect(await service.sync("acct_unknown")).toBeNull();
      expect(gateway.calls).toEqual([]);
    });

    it("answers 503 and keeps the stored state when Bachs is down", async () => {
      const account = await connect({ capabilities: CARD });
      gateway.failNext("getAccount", new BachsUnavailableError({ operation: "GET" }));

      expectProblem(await post("refresh"), "SERVICE_UNAVAILABLE", 503);
      expect(await stored()).toEqual(account);
    });

    it("allows 10 calls a minute", async () => {
      await connect();
      atBachs(CARD);

      for (let call = 0; call < 10; call++) expect((await post("refresh")).status).toBe(200);
      expect((await post("refresh")).status).toBe(429);
    });
  });

  describe("POST /payments/account/dashboard-link", () => {
    it("returns only a URL that isn't cached or logged", async () => {
      const logs = (["log", "warn", "error", "debug"] as const).map((level) =>
        vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
      );
      await connect();
      atBachs(CARD);

      const res = await post("dashboard-link");

      expect(res.status).toBe(200);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(res.body).toEqual({
        url: expect.stringMatching(/^https:\/\/dashboard\.bachs\.test\//) as string,
      });
      expect(JSON.stringify(logs.flatMap((spy) => spy.mock.calls))).not.toContain(
        "dashboard.bachs.test",
      );
    });

    it("answers 409 before onboarding is finished", async () => {
      await connect();
      gateway.failNext(
        "createLoginLink",
        new BachsRequestRefusedError({
          operation: "POST",
          status: 400,
          errorCode: "login_link_needs_onboarding",
        }),
      );

      expectProblem(await post("dashboard-link"), "CONFLICT", 409);
    });
  });

  it.each(["refresh", "dashboard-link"] as const)(
    "%s answers 404 without an account, or before Bachs has created it",
    async (action) => {
      expectProblem(await post(action), "NOT_FOUND", 404);
      await connect({ providerAccountId: null });
      expectProblem(await post(action), "NOT_FOUND", 404);
      expect(gateway.calls).toEqual([]);
    },
  );
});

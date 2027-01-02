import { Test, type TestingModule } from "@nestjs/testing";
import { ResilienceModule } from "@nestjs/resilience";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { inspect } from "node:util";
import { paymentsConfig, type PaymentsConfig } from "@/config/index.js";
import {
  BachsOutcomeUnknownError,
  BachsRequestRefusedError,
  BachsUnavailableError,
  BachsUnexpectedResponseError,
} from "./bachs.errors.js";
import { BachsPaymentsGateway } from "./bachs-payments-gateway.js";
import type { CheckoutInput, CreateAccountInput } from "./payments-gateway.js";

const KEY = "sk_sandbox_top-secret";
const ACCOUNT = "acct_1";
const SECRET_URL = "https://checkout.bachs.test/secret-session";
const AT = "2026-12-28T10:00:00Z";

interface Received {
  readonly method: string | undefined;
  readonly url: string | undefined;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

interface Reply {
  readonly status?: number;
  readonly headers?: Record<string, string>;
  readonly body?: unknown;
  readonly hang?: boolean;
  readonly drop?: boolean;
}

const charge = {
  payment_id: "ch_1",
  status: "succeeded",
  currency: "USD",
  amount: "42.00",
  amount_paid: "42.00",
  payment_method: "USD_CARD",
  checkout_id: "chk_1",
  refunds: ["ref_1"],
  created_at: AT,
  updated_at: "2026-12-28T10:00:00",
  completed_at: null,
  some_new_field: { nested: true },
};
const refund = {
  refund_id: "ref_1",
  charge_id: "ch_1",
  status: "success",
  requested_amount: "10.00",
  refunded_amount: "9.50",
  currency: "USD",
  completed_at: AT,
};
const dispute = {
  dispute_id: "dsp_1",
  charge_id: "ch_1",
  status: "needs_response",
  amount: "42.00",
  currency: "USD",
  updated_at: AT,
};
const account = {
  id: ACCOUNT,
  capabilities: {
    usd_card_payments: { status: "active", requested: true },
    payouts: { status: "pending" },
  },
  requirements: { currently_due: [], past_due: ["individual.id_number"] },
};
const session = { checkout_id: "chk_1", status: "open", expires_at: AT, reference: "r-1" };

const accountInput: CreateAccountInput = {
  contactEmail: "ada@example.com",
  displayName: "Ada Studio",
  country: "NG",
  entityType: "individual",
  capabilities: ["usd_card_payments"],
  internationalPayouts: false,
};
const checkoutInput: CheckoutInput = {
  amount: 4200,
  currency: "USD",
  platformFee: 0,
  paymentMethodTypes: ["USD_CARD"],
  customer: { email: "client@example.com", name: "Client" },
  reference: "lanx-inv-1-1",
  metadata: { invoiceId: "1" },
  successUrl: "https://app.example.com/p/invoices/token?paid=1",
  cancelUrl: "https://app.example.com/p/invoices/token",
  expiresInMinutes: 60,
};

describe("BachsPaymentsGateway", () => {
  let server: Server;
  let moduleRef: TestingModule;
  let gateway: BachsPaymentsGateway;
  let received: Received[];
  let replies: Reply[];

  const reply = (...next: Reply[]) => replies.push(...next);

  beforeEach(async () => {
    received = [];
    replies = [];
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        received.push({
          method: req.method,
          url: req.url,
          headers: req.headers,
          body: Buffer.concat(chunks).toString(),
        });
        const next = replies.shift() ?? { status: 599 };
        if (next.hang) return;
        if (next.drop) return void req.socket.destroy();
        res.writeHead(next.status ?? 200, { "x-request-id": "req_1", ...next.headers });
        res.end(typeof next.body === "string" ? next.body : JSON.stringify(next.body ?? {}));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

    const config: PaymentsConfig = {
      bachsApiKey: KEY,
      bachsWebhookSecret: undefined,
      bachsBaseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` as never,
      platformFeeBps: 0,
      settingsUrl: "https://app.example/settings/payments",
    };
    moduleRef = await Test.createTestingModule({
      imports: [ResilienceModule.forRoot()],
      providers: [BachsPaymentsGateway, { provide: paymentsConfig.KEY, useValue: config }],
    }).compile();
    gateway = moduleRef.get(BachsPaymentsGateway);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await moduleRef.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const failureOf = async (promise: Promise<unknown>): Promise<unknown> => {
    try {
      await promise;
    } catch (error) {
      return error;
    }
    throw new Error("Expected a failure");
  };

  describe("requests", () => {
    it.each<[string, unknown, string, () => Promise<unknown>]>([
      [
        "createCheckoutSession",
        { ...session, checkout_url: SECRET_URL },
        "POST /v1/checkout-sessions",
        () => gateway.createCheckoutSession(ACCOUNT, checkoutInput, "key-1"),
      ],
      [
        "getCheckoutSession",
        session,
        "GET /v1/checkout-sessions/chk_1",
        () => gateway.getCheckoutSession(ACCOUNT, "chk_1"),
      ],
      ["getCharge", charge, "GET /v1/payments/ch_1", () => gateway.getCharge(ACCOUNT, "ch_1")],
      ["getRefund", refund, "GET /v1/refunds/ref_1", () => gateway.getRefund(ACCOUNT, "ref_1")],
      [
        "listRefunds",
        { total: 1, items: [refund] },
        "GET /v1/refunds?limit=100",
        () => gateway.listRefunds(ACCOUNT, { limit: 100 }),
      ],
      ["getDispute", dispute, "GET /v1/disputes/dsp_1", () => gateway.getDispute(ACCOUNT, "dsp_1")],
      [
        "listDisputes",
        { total: 1, items: [dispute] },
        "GET /v1/disputes?from_date=2026-12-14T00%3A00%3A00.000Z&limit=100&offset=0",
        () => gateway.listDisputes(ACCOUNT, { from: new Date("2026-12-14") }),
      ],
    ])("%s acts as the account", async (_, body, line, call) => {
      reply({ body });
      await call();

      expect(received).toHaveLength(1);
      expect(`${received[0]?.method} ${received[0]?.url}`).toBe(line);
      expect(received[0]?.headers).toMatchObject({
        authorization: `Bearer ${KEY}`,
        "x-account-id": ACCOUNT,
      });
    });

    it.each<[string, unknown, string, () => Promise<unknown>]>([
      [
        "createAccount",
        account,
        "POST /v1/accounts",
        () => gateway.createAccount(accountInput, "key-1"),
      ],
      ["getAccount", account, "GET /v1/accounts/acct_1", () => gateway.getAccount(ACCOUNT)],
      [
        "createAccountLink",
        { url: SECRET_URL, expires_at: AT },
        "POST /v1/accounts/acct_1/account-links",
        () =>
          gateway.createAccountLink(ACCOUNT, {
            type: "onboarding",
            returnUrl: "https://a.example/r",
            refreshUrl: "https://a.example/f",
          }),
      ],
      [
        "createLoginLink",
        { url: SECRET_URL },
        "POST /v1/accounts/acct_1/login_links",
        () => gateway.createLoginLink(ACCOUNT),
      ],
    ])("%s is a platform call", async (_, body, line, call) => {
      reply({ body });
      await call();

      expect(`${received[0]?.method} ${received[0]?.url}`).toBe(line);
      expect(received[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
      expect(received[0]?.headers).not.toHaveProperty("x-account-id");
    });

    it("refuses to send an acting call without an account", async () => {
      await expect(gateway.getCharge("", "ch_1")).rejects.toThrow("Missing acting account");
      await expect(gateway.createCheckoutSession(" ", checkoutInput, "k")).rejects.toThrow(
        "Missing acting account",
      );
      expect(received).toHaveLength(0);
    });

    it("escapes ids in the path", async () => {
      reply({ body: charge });
      await gateway.getCharge(ACCOUNT, "../accounts?x=1");
      expect(received[0]?.url).toBe("/v1/payments/..%2Faccounts%3Fx%3D1");
    });

    it("creates accounts that keep losses and fees off Lanx", async () => {
      reply({ status: 201, body: account });
      await gateway.createAccount(accountInput, "account-1");

      expect(received[0]?.headers["idempotency-key"]).toBe("account-1");
      expect(JSON.parse(received[0]?.body ?? "")).toEqual({
        contact_email: "ada@example.com",
        display_name: "Ada Studio",
        country: "NG",
        entity_type: "individual",
        capabilities: { usd_card_payments: { requested: true } },
        responsibilities: { losses: { collector: "bachs" }, fees: { collector: "bachs" } },
        dashboard: "express",
      });
    });

    it("asks for international payouts only when told to", async () => {
      reply({ status: 201, body: account });
      await gateway.createAccount(
        { ...accountInput, country: "GH", internationalPayouts: true },
        "account-1",
      );

      expect(JSON.parse(received[0]?.body ?? "")).toMatchObject({
        capabilities: {
          usd_card_payments: { requested: true },
          payouts: { requested: true, international: true },
        },
      });
    });

    it("sends a direct charge, with the fee only when there is one", async () => {
      const body = { ...session, checkout_url: SECRET_URL };
      reply({ status: 201, body }, { status: 201, body });
      await gateway.createCheckoutSession(ACCOUNT, checkoutInput, "checkout-1-1");
      await gateway.createCheckoutSession(ACCOUNT, { ...checkoutInput, platformFee: 105 }, "k2");

      expect(received[0]?.headers["idempotency-key"]).toBe("checkout-1-1");
      const first: unknown = JSON.parse(received[0]?.body ?? "");
      expect(first).toMatchObject({ pricing: { currency: "USD", amount: "42.00" } });
      expect(first).not.toHaveProperty("platform_fee");
      expect(first).not.toHaveProperty("transfer_data");
      expect(JSON.parse(received[1]?.body ?? "")).toMatchObject({ platform_fee: "1.05" });
    });
  });

  describe("responses", () => {
    it("maps an account", async () => {
      reply({ body: account });
      await expect(gateway.getAccount(ACCOUNT)).resolves.toEqual({
        id: ACCOUNT,
        capabilities: { usd_card_payments: "active", payouts: "pending" },
        requirementsDue: true,
      });
    });

    it("maps a charge to minor units, reading times without an offset as UTC", async () => {
      reply({ body: charge });
      await expect(gateway.getCharge(ACCOUNT, "ch_1")).resolves.toEqual({
        id: "ch_1",
        status: "succeeded",
        currency: "USD",
        amount: 4200,
        amountPaid: 4200,
        paymentMethod: "USD_CARD",
        checkoutId: "chk_1",
        reference: null,
        refundIds: ["ref_1"],
        createdAt: new Date(AT),
        updatedAt: new Date(AT),
        completedAt: null,
      });
    });

    it("maps a session with its charge", async () => {
      reply({ body: { ...session, status: "completed", charge } });
      await expect(gateway.getCheckoutSession(ACCOUNT, "chk_1")).resolves.toEqual({
        id: "chk_1",
        status: "completed",
        url: null,
        expiresAt: new Date(AT),
        reference: "r-1",
        chargeId: "ch_1",
      });
    });

    it("uses the refunded amount once known, else the requested one", async () => {
      reply({
        body: { items: [refund, { ...refund, status: "processing", refunded_amount: null }] },
      });
      await expect(gateway.listRefunds(ACCOUNT, { limit: 2 })).resolves.toMatchObject([
        { status: "succeeded", amount: 950 },
        { status: "processing", amount: 1000 },
      ]);
    });

    it("pages through disputes and drops a repeated one", async () => {
      reply(
        { body: { total: 3, items: [dispute, { ...dispute, dispute_id: "dsp_2" }] } },
        { body: { total: 3, items: [{ ...dispute, dispute_id: "dsp_2" }] } },
      );
      const disputes = await gateway.listDisputes(ACCOUNT, { from: new Date(AT) });

      expect(disputes.map(({ id }) => id)).toEqual(["dsp_1", "dsp_2"]);
      expect(received[1]?.url).toContain("offset=2");
    });

    it.each([
      ["a missing field", { ...charge, amount: undefined }],
      ["extra precision", { ...charge, amount_paid: "42.001" }],
      ["an unknown currency", { ...charge, currency: "USDC" }],
      ["a bad date", { ...charge, updated_at: "soon" }],
      ["no JSON", "<html>"],
    ])("reports a read with %s without retrying", async (_, body) => {
      reply({ body });
      await expect(gateway.getCharge(ACCOUNT, "ch_1")).rejects.toBeInstanceOf(
        BachsUnexpectedResponseError,
      );
      expect(received).toHaveLength(1);
    });

    it("treats a write whose answer can't be read as unknown", async () => {
      reply({ status: 201, body: session });
      await expect(
        gateway.createCheckoutSession(ACCOUNT, checkoutInput, "k"),
      ).rejects.toBeInstanceOf(BachsOutcomeUnknownError);
    });
  });

  describe("reads that fail", () => {
    it("returns the result after two failures", async () => {
      reply({ status: 503 }, { drop: true }, { body: charge });
      await expect(gateway.getCharge(ACCOUNT, "ch_1")).resolves.toMatchObject({ id: "ch_1" });
      expect(received).toHaveLength(3);
    });

    it("gives up after three attempts", async () => {
      reply({ status: 500 }, { status: 502 }, { status: 503 });
      const error = await failureOf(gateway.getCharge(ACCOUNT, "ch_1"));
      expect(error).toBeInstanceOf(BachsUnavailableError);
      expect(error).toMatchObject({ status: 503, requestId: "req_1" });
      expect(received).toHaveLength(3);
    });

    it("doesn't retry a refusal", async () => {
      reply({ status: 404, body: { detail: "No such payment", error_code: "NOT_FOUND" } });
      const error = await failureOf(gateway.getCharge(ACCOUNT, "ch_1"));
      expect(error).toBeInstanceOf(BachsRequestRefusedError);
      expect(error).toMatchObject({ status: 404, errorCode: "NOT_FOUND" });
      expect(received).toHaveLength(1);
    });

    it("hands a long Retry-After to the caller", async () => {
      reply({ status: 429, headers: { "retry-after": "30" } });
      await expect(gateway.getCharge(ACCOUNT, "ch_1")).rejects.toMatchObject({
        name: "BachsUnavailableError",
        retryAfterSeconds: 30,
      });
      expect(received).toHaveLength(1);
    });

    it("stops calling Bachs once most reads fail", async () => {
      for (let call = 0; call < 4; call++) {
        await failureOf(gateway.getCharge(ACCOUNT, "ch_1"));
      }
      const sent = received.length;
      const error = await failureOf(gateway.getCharge(ACCOUNT, "ch_1"));

      expect(error).toBeInstanceOf(BachsUnavailableError);
      expect(error).toMatchObject({ retryAfterSeconds: 30 });
      expect(received).toHaveLength(sent);
    }, 15_000);

    it("stops when the caller aborts", async () => {
      reply({ hang: true });
      const controller = new AbortController();
      const reason = new Error("job cancelled");
      const result = failureOf(gateway.getCharge(ACCOUNT, "ch_1", { signal: controller.signal }));
      await vi.waitFor(() => expect(received).toHaveLength(1));
      controller.abort(reason);

      await expect(result).resolves.toBe(reason);
      expect(received).toHaveLength(1);
    });
  });

  describe("writes that fail", () => {
    const write = () => gateway.createCheckoutSession(ACCOUNT, checkoutInput, "k");

    it.each<[string, Reply]>([
      ["a 5xx", { status: 502 }],
      ["a dropped connection", { drop: true }],
    ])("sends once and reports an unknown outcome on %s", async (_, next) => {
      reply(next);
      await expect(write()).rejects.toBeInstanceOf(BachsOutcomeUnknownError);
      expect(received).toHaveLength(1);
    });

    it("reports an unknown outcome on a timeout", async () => {
      const timeout = new AbortController();
      const spy = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
      reply({ hang: true });
      const result = failureOf(write());
      await vi.waitFor(() => expect(received).toHaveLength(1));
      timeout.abort(new DOMException("timed out", "TimeoutError"));

      await expect(result).resolves.toBeInstanceOf(BachsOutcomeUnknownError);
      expect(spy).toHaveBeenCalledWith(10_000);
      expect(received).toHaveLength(1);
    });

    it.each<[number, string]>([
      [429, "TOO_MANY_REQUESTS"],
      [409, "IDEMPOTENCY_IN_PROGRESS"],
    ])("reports %i %s as unavailable", async (status, error_code) => {
      reply({ status, body: { error_code }, headers: { "retry-after": "3" } });
      await expect(write()).rejects.toMatchObject({
        name: "BachsUnavailableError",
        errorCode: error_code,
        retryAfterSeconds: 3,
      });
      expect(received).toHaveLength(1);
    });

    it.each<[number, string]>([
      [409, "IDEMPOTENCY_CONFLICT"],
      [422, "VALIDATION_ERROR"],
      [401, "UNAUTHORIZED"],
    ])("reports %i %s as a refusal", async (status, error_code) => {
      reply({ status, body: { error_code } });
      await expect(write()).rejects.toMatchObject({
        name: "BachsRequestRefusedError",
        status,
        errorCode: error_code,
      });
    });

    it("doesn't follow a redirect", async () => {
      reply({ status: 307, headers: { location: "/elsewhere" } });
      await expect(write()).rejects.toBeInstanceOf(BachsOutcomeUnknownError);
      expect(received).toHaveLength(1);
    });
  });

  it("keeps the key, URLs and response bodies out of errors and output", async () => {
    const output: string[] = [];
    for (const stream of [process.stdout, process.stderr]) {
      vi.spyOn(stream, "write").mockImplementation((chunk) => {
        output.push(String(chunk));
        return true;
      });
    }
    const leaky = { ...session, checkout_url: SECRET_URL, detail: "secret-detail" };
    reply(
      { status: 422, body: { ...leaky, error_code: "secret-detail is not a code" } },
      { status: 500, body: leaky },
      { status: 201, body: { ...leaky, status: "secret-detail" } },
      { body: `{"detail":"secret-detail"` },
      { body: { ...charge, amount: "secret-detail" } },
    );
    const errors = [
      await failureOf(gateway.createCheckoutSession(ACCOUNT, checkoutInput, "k")),
      await failureOf(gateway.createCheckoutSession(ACCOUNT, checkoutInput, "k")),
      await failureOf(gateway.createCheckoutSession(ACCOUNT, checkoutInput, "k")),
      await failureOf(gateway.getCharge(ACCOUNT, "ch_1")),
      await failureOf(gateway.getCharge(ACCOUNT, "ch_1")),
    ];
    vi.restoreAllMocks();

    const text = [...output, ...errors.map((error) => inspect(error, { depth: 10 }))].join("\n");
    for (const secret of ["top-secret", "secret-session", "secret-detail", "invoices/token"]) {
      expect(text).not.toContain(secret);
    }
  });
});

import { Inject, Injectable } from "@nestjs/common";
import {
  RejectionError,
  type ResiliencePolicy,
  ResilienceService,
  ResilienceTimeoutError,
} from "@nestjs/resilience";
import { z } from "zod";
import { paymentsConfig, type PaymentsConfig } from "@/config/index.js";
import { MoneyRangeError } from "@/core/money/index.js";
import {
  type BachsErrorContext,
  BachsOutcomeUnknownError,
  BachsRequestRefusedError,
  BachsUnavailableError,
  BachsUnexpectedResponseError,
} from "./bachs.errors.js";
import {
  accountLinkSchema,
  accountSchema,
  chargeSchema,
  checkoutSchema,
  disputeListSchema,
  disputeSchema,
  errorBodySchema,
  loginLinkSchema,
  openedCheckoutSchema,
  refundListSchema,
  refundSchema,
} from "./bachs.schemas.js";
import { toDecimalAmount } from "./decimal-amount.js";
import {
  type AccountLinkInput,
  type CheckoutInput,
  type CreateAccountInput,
  type GatewayCallOptions,
  type OpenedCheckout,
  PaymentsGateway,
  type ProviderAccount,
  type ProviderCharge,
  type ProviderCheckout,
  type ProviderDispute,
  type ProviderLink,
  type ProviderRefund,
} from "./payments-gateway.js";

export const BACHS_TIMEOUT_MS = 10_000;
const READ_ATTEMPTS = 3;
const READS_PER_MINUTE = 90;
const RETRY_BASE_MS = 200;
const MAX_RETRY_WAIT_MS = 2_000;
const PAGE_SIZE = 100;

interface BachsRequest<S extends z.ZodType> {
  readonly method: "GET" | "POST";
  /** Path template; `{name}` placeholders are filled from `params`. */
  readonly path: string;
  readonly params?: Readonly<Record<string, string>>;
  readonly query?: Readonly<Record<string, string>>;
  readonly actingAccountId?: string;
  readonly idempotencyKey?: string;
  readonly body?: unknown;
  readonly schema: S;
}

type ReadRequest<S extends z.ZodType> = Omit<BachsRequest<S>, "method" | "idempotencyKey" | "body">;
type WriteRequest<S extends z.ZodType> = Omit<BachsRequest<S>, "method" | "query">;

@Injectable()
export class BachsPaymentsGateway extends PaymentsGateway {
  private readonly reads: ResiliencePolicy;

  constructor(
    @Inject(paymentsConfig.KEY) private readonly config: PaymentsConfig,
    resilience: ResilienceService,
  ) {
    super();
    this.reads = resilience.create(
      {
        timeout: BACHS_TIMEOUT_MS,
        retry: { attempts: READ_ATTEMPTS, retryIf: isRetryable, backoff: retryDelay },
        circuitBreaker: { recordIf: isOutage },
        outboundRateLimit: {
          limit: READS_PER_MINUTE,
          interval: "1m",
          maxWait: MAX_RETRY_WAIT_MS,
        },
      },
      "bachs-reads",
    );
  }

  createAccount(
    input: CreateAccountInput,
    idempotencyKey: string,
    options?: GatewayCallOptions,
  ): Promise<ProviderAccount> {
    return this.write(
      {
        path: "/v1/accounts",
        idempotencyKey,
        body: {
          contact_email: input.contactEmail,
          display_name: input.displayName,
          country: input.country,
          entity_type: input.entityType,
          capabilities: {
            ...Object.fromEntries(input.capabilities.map((name) => [name, { requested: true }])),
            ...(input.internationalPayouts && {
              payouts: { requested: true, international: true },
            }),
          },
          // Fixed at creation, and Bachs's default makes Lanx liable for losses (ADR-0022).
          responsibilities: { losses: { collector: "bachs" }, fees: { collector: "bachs" } },
          dashboard: "express",
        },
        schema: accountSchema,
      },
      options,
    );
  }

  getAccount(accountId: string, options?: GatewayCallOptions): Promise<ProviderAccount> {
    return this.read(
      { path: "/v1/accounts/{accountId}", params: { accountId }, schema: accountSchema },
      options,
    );
  }

  createAccountLink(
    accountId: string,
    input: AccountLinkInput,
    options?: GatewayCallOptions,
  ): Promise<ProviderLink> {
    return this.write(
      {
        path: "/v1/accounts/{accountId}/account-links",
        params: { accountId },
        body: { type: input.type, return_url: input.returnUrl, refresh_url: input.refreshUrl },
        schema: accountLinkSchema,
      },
      options,
    );
  }

  createLoginLink(accountId: string, options?: GatewayCallOptions): Promise<{ url: string }> {
    return this.write(
      {
        path: "/v1/accounts/{accountId}/login_links",
        params: { accountId },
        schema: loginLinkSchema,
      },
      options,
    );
  }

  createCheckoutSession(
    accountId: string,
    input: CheckoutInput,
    idempotencyKey: string,
    options?: GatewayCallOptions,
  ): Promise<OpenedCheckout> {
    return this.write(
      {
        path: "/v1/checkout-sessions",
        actingAccountId: accountId,
        idempotencyKey,
        body: {
          pricing: {
            currency: input.currency,
            amount: toDecimalAmount(input.amount, input.currency),
          },
          payment_method_types: input.paymentMethodTypes,
          customer: { email: input.customer.email, name: input.customer.name },
          reference: input.reference,
          metadata: input.metadata,
          ...(input.platformFee !== 0 && {
            platform_fee: toDecimalAmount(input.platformFee, input.currency),
          }),
          success_url: input.successUrl,
          cancel_url: input.cancelUrl,
          expires_in_minutes: input.expiresInMinutes,
        },
        schema: openedCheckoutSchema,
      },
      options,
    );
  }

  getCheckoutSession(
    accountId: string,
    checkoutId: string,
    options?: GatewayCallOptions,
  ): Promise<ProviderCheckout> {
    return this.read(
      {
        path: "/v1/checkout-sessions/{checkoutId}",
        params: { checkoutId },
        actingAccountId: accountId,
        schema: checkoutSchema,
      },
      options,
    );
  }

  getCharge(
    accountId: string,
    chargeId: string,
    options?: GatewayCallOptions,
  ): Promise<ProviderCharge> {
    return this.read(
      {
        path: "/v1/payments/{chargeId}",
        params: { chargeId },
        actingAccountId: accountId,
        schema: chargeSchema,
      },
      options,
    );
  }

  getRefund(
    accountId: string,
    refundId: string,
    options?: GatewayCallOptions,
  ): Promise<ProviderRefund> {
    return this.read(
      {
        path: "/v1/refunds/{refundId}",
        params: { refundId },
        actingAccountId: accountId,
        schema: refundSchema,
      },
      options,
    );
  }

  async listRefunds(
    accountId: string,
    input: { limit: number },
    options?: GatewayCallOptions,
  ): Promise<ProviderRefund[]> {
    const { items } = await this.read(
      {
        path: "/v1/refunds",
        query: { limit: String(input.limit) },
        actingAccountId: accountId,
        schema: refundListSchema,
      },
      options,
    );
    return items;
  }

  getDispute(
    accountId: string,
    disputeId: string,
    options?: GatewayCallOptions,
  ): Promise<ProviderDispute> {
    return this.read(
      {
        path: "/v1/disputes/{disputeId}",
        params: { disputeId },
        actingAccountId: accountId,
        schema: disputeSchema,
      },
      options,
    );
  }

  async listDisputes(
    accountId: string,
    input: { from: Date },
    options?: GatewayCallOptions,
  ): Promise<ProviderDispute[]> {
    // Keyed by id: a dispute opened between two pages shifts the offsets and repeats a row.
    const disputes = new Map<string, ProviderDispute>();
    for (let offset = 0; ;) {
      const page = await this.read(
        {
          path: "/v1/disputes",
          query: {
            from_date: input.from.toISOString(),
            limit: String(PAGE_SIZE),
            offset: String(offset),
          },
          actingAccountId: accountId,
          schema: disputeListSchema,
        },
        options,
      );
      for (const dispute of page.items) disputes.set(dispute.id, dispute);
      offset += page.items.length;
      if (page.items.length === 0 || offset >= page.total) return [...disputes.values()];
    }
  }

  private async read<S extends z.ZodType>(
    request: ReadRequest<S>,
    options: GatewayCallOptions = {},
  ): Promise<z.output<S>> {
    const operation = `GET ${request.path}`;
    try {
      return await this.reads.execute(
        ({ signal }) => this.send({ ...request, method: "GET" }, signal),
        options.signal ? { signal: options.signal } : {},
      );
    } catch (error) {
      if (error instanceof ResilienceTimeoutError) {
        throw new BachsUnavailableError({ operation }, { cause: error });
      }
      if (error instanceof RejectionError) {
        const retryAfterSeconds = Math.ceil((error.retryAfterMs ?? 0) / 1000) || undefined;
        throw new BachsUnavailableError({ operation, retryAfterSeconds }, { cause: error });
      }
      throw error;
    }
  }

  private write<S extends z.ZodType>(
    request: WriteRequest<S>,
    options: GatewayCallOptions = {},
  ): Promise<z.output<S>> {
    const timeout = AbortSignal.timeout(BACHS_TIMEOUT_MS);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    return this.send({ ...request, method: "POST" }, signal);
  }

  private async send<S extends z.ZodType>(
    request: BachsRequest<S>,
    signal: AbortSignal,
  ): Promise<z.output<S>> {
    const operation = `${request.method} ${request.path}`;
    const isWrite = request.method === "POST";
    const url = this.urlFor(request);
    const init = this.initFor(request, signal);
    signal.throwIfAborted();

    let response: Response;
    let text: string;
    try {
      response = await fetch(url, init);
      text = await response.text();
    } catch (error) {
      if (isWrite) throw new BachsOutcomeUnknownError({ operation }, { cause: error });
      if (signal.aborted) throw signal.reason;
      throw new BachsUnavailableError({ operation }, { cause: error });
    }

    const body = parseJson(text);
    const context: BachsErrorContext = {
      operation,
      status: response.status,
      errorCode: errorBodySchema.safeParse(body).data?.error_code,
      requestId: response.headers.get("x-request-id") ?? undefined,
      retryAfterSeconds: retryAfterSeconds(response.headers),
    };
    if (!response.ok) throw failureFor(context, isWrite);

    const result = parseBody(request.schema, body);
    if (result.ok) return result.data;
    if (isWrite) throw new BachsOutcomeUnknownError(context);
    throw new BachsUnexpectedResponseError(context, result.reason);
  }

  private urlFor({ path, params = {}, query = {} }: BachsRequest<z.ZodType>): URL {
    const filled = path.replace(/\{(\w+)\}/g, (_, name: string) => {
      const value = params[name];
      if (!value) throw new Error(`Missing ${name} for ${path}`);
      return encodeURIComponent(value);
    });
    const url = new URL(filled, this.config.bachsBaseUrl);
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    return url;
  }

  private initFor(request: BachsRequest<z.ZodType>, signal: AbortSignal): RequestInit {
    const headers = new Headers({
      Accept: "application/json",
      Authorization: `Bearer ${this.config.bachsApiKey}`,
    });
    if (request.actingAccountId !== undefined) {
      // Without this header Bachs treats the call as Lanx's own.
      if (request.actingAccountId.trim() === "") {
        throw new Error(`Missing acting account for ${request.path}`);
      }
      headers.set("X-Account-Id", request.actingAccountId);
    }
    if (request.idempotencyKey !== undefined) {
      headers.set("Idempotency-Key", request.idempotencyKey);
    }
    if (request.body !== undefined) headers.set("Content-Type", "application/json");
    return {
      method: request.method,
      headers,
      redirect: "error",
      signal,
      ...(request.body !== undefined && { body: JSON.stringify(request.body) }),
    };
  }
}

const failureFor = (context: BachsErrorContext, isWrite: boolean): Error => {
  const { status = 0, errorCode } = context;
  if (status === 429 || (status === 409 && errorCode === "IDEMPOTENCY_IN_PROGRESS")) {
    return new BachsUnavailableError(context);
  }
  if (status >= 500 || status === 408) {
    return isWrite ? new BachsOutcomeUnknownError(context) : new BachsUnavailableError(context);
  }
  return new BachsRequestRefusedError(context);
};

const isRetryable = (error: unknown): boolean =>
  error instanceof ResilienceTimeoutError ||
  (error instanceof BachsUnavailableError &&
    (error.retryAfterSeconds ?? 0) * 1000 <= MAX_RETRY_WAIT_MS);

const isOutage = (error: unknown): boolean =>
  error instanceof ResilienceTimeoutError ||
  (error instanceof BachsUnavailableError && error.status !== 429);

const retryDelay = (attempt: number, error: unknown): number => {
  if (error instanceof BachsUnavailableError && error.retryAfterSeconds !== undefined) {
    return error.retryAfterSeconds * 1000;
  }
  return Math.round(RETRY_BASE_MS * 2 ** (attempt - 1) * (0.5 + Math.random() / 2));
};

const retryAfterSeconds = (headers: Headers): number | undefined => {
  const value = headers.get("retry-after");
  return value !== null && /^\d{1,6}$/.test(value) ? Number(value) : undefined;
};

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

type ParsedBody<T> =
  { readonly ok: true; readonly data: T } | { readonly ok: false; readonly reason: string };

const parseBody = <S extends z.ZodType>(schema: S, body: unknown): ParsedBody<z.output<S>> => {
  try {
    const parsed = schema.safeParse(body);
    if (parsed.success) return { ok: true, data: parsed.data };
    // Paths only: messages could repeat values from the body.
    const paths = parsed.error.issues.map((issue) => issue.path.join(".") || "body");
    return { ok: false, reason: `invalid ${[...new Set(paths)].join(", ")}` };
  } catch (error) {
    if (error instanceof MoneyRangeError) return { ok: false, reason: error.message };
    throw error;
  }
};

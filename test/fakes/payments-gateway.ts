import { randomUUID } from "node:crypto";
import {
  type AccountLinkInput,
  BachsRequestRefusedError,
  type CheckoutInput,
  type CreateAccountInput,
  type OpenedCheckout,
  PaymentsGateway,
  type ProviderAccount,
  type ProviderCharge,
  type ProviderCheckout,
  type ProviderDispute,
  type ProviderLink,
  type ProviderRefund,
} from "@/core/bachs/index.js";

type GatewayMethod = Exclude<keyof PaymentsGateway, symbol>;

interface Owned<T> {
  readonly accountId: string;
  value: T;
}

const FAKE_NOW = new Date("2026-01-01T00:00:00.000Z");
const newId = (prefix: string) => `${prefix}_${randomUUID()}`;

export class FakePaymentsGateway extends PaymentsGateway {
  readonly calls: { readonly method: GatewayMethod; readonly args: readonly unknown[] }[] = [];
  now: Date = FAKE_NOW;

  private readonly accounts = new Map<string, ProviderAccount>();
  private readonly checkouts = new Map<string, Owned<ProviderCheckout>>();
  private readonly checkoutInputs = new Map<string, CheckoutInput>();
  private readonly charges = new Map<string, Owned<ProviderCharge>>();
  private readonly refunds = new Map<string, Owned<ProviderRefund>>();
  private readonly disputes = new Map<string, Owned<ProviderDispute>>();
  private readonly replays = new Map<string, { body: string; result: unknown }>();
  private readonly failures: { method: GatewayMethod; error: Error; afterEffect: boolean }[] = [];

  /** Fails the next call. `afterEffect` lets the write happen first, as when a response is lost. */
  failNext(method: GatewayMethod, error: Error, { afterEffect = false } = {}): void {
    this.failures.push({ method, error, afterEffect });
  }

  callsTo(method: GatewayMethod) {
    return this.calls.filter((call) => call.method === method);
  }

  setAccount(account: ProviderAccount): void {
    this.accounts.set(account.id, account);
  }

  /** Records money received on a checkout; a second payment tops up the same charge. */
  pay(
    checkoutId: string,
    { amount, ...patch }: { amount?: number } & Partial<ProviderCharge> = {},
  ): ProviderCharge {
    const checkout = this.find(this.checkouts, checkoutId);
    const input = this.checkoutInputs.get(checkoutId);
    if (!input) throw new Error(`No input for checkout ${checkoutId}`);
    const previous =
      checkout.value.chargeId === null
        ? undefined
        : this.find(this.charges, checkout.value.chargeId).value;
    const amountPaid = (previous?.amountPaid ?? 0) + (amount ?? input.amount);
    const charge: ProviderCharge = {
      id: previous?.id ?? newId("ch"),
      status: amountPaid < input.amount ? "underpaid" : "succeeded",
      currency: input.currency,
      amount: input.amount,
      amountPaid,
      paymentMethod: input.paymentMethodTypes[0] ?? null,
      checkoutId,
      reference: input.reference,
      refundIds: previous?.refundIds ?? [],
      createdAt: previous?.createdAt ?? this.now,
      updatedAt: this.now,
      completedAt: amountPaid < input.amount ? null : this.now,
      ...patch,
    };
    this.charges.set(charge.id, { accountId: checkout.accountId, value: charge });
    checkout.value = {
      ...checkout.value,
      status: amountPaid < input.amount ? checkout.value.status : "completed",
      chargeId: charge.id,
    };
    return charge;
  }

  expireCheckout(checkoutId: string): void {
    const checkout = this.find(this.checkouts, checkoutId);
    checkout.value = { ...checkout.value, status: "expired" };
  }

  refund(chargeId: string, patch: Partial<ProviderRefund> = {}): ProviderRefund {
    const charge = this.find(this.charges, chargeId);
    const refund: ProviderRefund = {
      id: newId("ref"),
      chargeId,
      status: "succeeded",
      amount: charge.value.amountPaid ?? charge.value.amount,
      currency: charge.value.currency,
      completedAt: this.now,
      ...patch,
    };
    this.refunds.set(refund.id, { accountId: charge.accountId, value: refund });
    if (!charge.value.refundIds.includes(refund.id)) {
      charge.value = { ...charge.value, refundIds: [...charge.value.refundIds, refund.id] };
    }
    return refund;
  }

  dispute(chargeId: string, patch: Partial<ProviderDispute> = {}): ProviderDispute {
    const charge = this.find(this.charges, chargeId);
    const dispute: ProviderDispute = {
      id: newId("dsp"),
      chargeId,
      status: "needs_response",
      amount: charge.value.amountPaid ?? charge.value.amount,
      currency: charge.value.currency,
      chargeAmount: null,
      chargeCurrency: null,
      reason: "fraudulent",
      responseDeadlineAt: null,
      updatedAt: this.now,
      ...patch,
    };
    this.disputes.set(dispute.id, { accountId: charge.accountId, value: dispute });
    return dispute;
  }

  createAccount(input: CreateAccountInput, idempotencyKey: string): Promise<ProviderAccount> {
    return this.run("createAccount", [input, idempotencyKey], () =>
      this.once(`platform:${idempotencyKey}`, input, () => {
        const account: ProviderAccount = {
          id: newId("acct"),
          capabilities: Object.fromEntries(input.capabilities.map((name) => [name, "pending"])),
          requirementsDue: true,
        };
        this.accounts.set(account.id, account);
        return account;
      }),
    );
  }

  getAccount(accountId: string): Promise<ProviderAccount> {
    return this.run("getAccount", [accountId], () => this.requireAccount(accountId));
  }

  createAccountLink(accountId: string, input: AccountLinkInput): Promise<ProviderLink> {
    return this.run("createAccountLink", [accountId, input], () => {
      this.requireAccount(accountId);
      return {
        url: `https://connect.bachs.test/${newId("alnk")}`,
        expiresAt: new Date(this.now.getTime() + 5 * 60_000),
      };
    });
  }

  createLoginLink(accountId: string): Promise<{ url: string }> {
    return this.run("createLoginLink", [accountId], () => {
      this.requireAccount(accountId);
      return { url: `https://dashboard.bachs.test/${newId("login")}` };
    });
  }

  createCheckoutSession(
    accountId: string,
    input: CheckoutInput,
    idempotencyKey: string,
  ): Promise<OpenedCheckout> {
    return this.run("createCheckoutSession", [accountId, input, idempotencyKey], () =>
      this.once(`${accountId}:${idempotencyKey}`, input, () => {
        this.requireAccount(accountId);
        const id = newId("chk");
        const checkout: OpenedCheckout = {
          id,
          status: "open",
          url: `https://checkout.bachs.test/${id}`,
          expiresAt: new Date(this.now.getTime() + input.expiresInMinutes * 60_000),
          reference: input.reference,
          chargeId: null,
        };
        this.checkouts.set(id, { accountId, value: { ...checkout, url: null } });
        this.checkoutInputs.set(id, input);
        return checkout;
      }),
    );
  }

  getCheckoutSession(accountId: string, checkoutId: string): Promise<ProviderCheckout> {
    return this.run("getCheckoutSession", [accountId, checkoutId], () =>
      this.requireOwned(this.checkouts, accountId, checkoutId),
    );
  }

  getCharge(accountId: string, chargeId: string): Promise<ProviderCharge> {
    return this.run("getCharge", [accountId, chargeId], () =>
      this.requireOwned(this.charges, accountId, chargeId),
    );
  }

  getRefund(accountId: string, refundId: string): Promise<ProviderRefund> {
    return this.run("getRefund", [accountId, refundId], () =>
      this.requireOwned(this.refunds, accountId, refundId),
    );
  }

  listRefunds(accountId: string, input: { limit: number }): Promise<ProviderRefund[]> {
    return this.run("listRefunds", [accountId, input], () =>
      this.ownedBy(this.refunds, accountId).slice(0, input.limit),
    );
  }

  getDispute(accountId: string, disputeId: string): Promise<ProviderDispute> {
    return this.run("getDispute", [accountId, disputeId], () =>
      this.requireOwned(this.disputes, accountId, disputeId),
    );
  }

  listDisputes(accountId: string, input: { from: Date }): Promise<ProviderDispute[]> {
    return this.run("listDisputes", [accountId, input], () =>
      this.ownedBy(this.disputes, accountId).filter(({ updatedAt }) => updatedAt >= input.from),
    );
  }

  private async run<T>(
    method: GatewayMethod,
    args: readonly unknown[],
    effect: () => T,
  ): Promise<T> {
    this.calls.push({ method, args });
    const index = this.failures.findIndex((failure) => failure.method === method);
    const [failure] = index === -1 ? [] : this.failures.splice(index, 1);
    if (failure && !failure.afterEffect) throw failure.error;
    const result = effect();
    if (failure) throw failure.error;
    return Promise.resolve(result);
  }

  private once<T>(key: string, input: unknown, create: () => T): T {
    const body = JSON.stringify(input);
    const replay = this.replays.get(key);
    if (replay && replay.body !== body) throw refused(409, "IDEMPOTENCY_CONFLICT");
    if (replay) return replay.result as T;
    const result = create();
    this.replays.set(key, { body, result });
    return result;
  }

  private requireAccount(accountId: string): ProviderAccount {
    const account = this.accounts.get(accountId);
    if (!account) throw refused(404, "NOT_FOUND");
    return account;
  }

  private requireOwned<T>(store: Map<string, Owned<T>>, accountId: string, id: string): T {
    const owned = store.get(id);
    if (owned?.accountId !== accountId) throw refused(404, "NOT_FOUND");
    return owned.value;
  }

  private ownedBy<T>(store: Map<string, Owned<T>>, accountId: string): T[] {
    return [...store.values()]
      .filter((owned) => owned.accountId === accountId)
      .map(({ value }) => value)
      .reverse();
  }

  private find<T>(store: Map<string, Owned<T>>, id: string): Owned<T> {
    const owned = store.get(id);
    if (!owned) throw new Error(`Unknown fake object ${id}`);
    return owned;
  }
}

const refused = (status: number, errorCode: string) =>
  new BachsRequestRefusedError({ operation: "fake", status, errorCode });

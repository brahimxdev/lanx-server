import type { CurrencyCode } from "@/core/reference/currencies.js";

export const PROVIDER_CHECKOUT_STATUSES = ["open", "completed", "expired", "cancelled"] as const;
export type ProviderCheckoutStatus = (typeof PROVIDER_CHECKOUT_STATUSES)[number];

export const PROVIDER_REFUND_STATUSES = ["processing", "succeeded", "failed"] as const;
export type ProviderRefundStatus = (typeof PROVIDER_REFUND_STATUSES)[number];

export const PROVIDER_DISPUTE_STATUSES = [
  "needs_response",
  "under_review",
  "won",
  "lost",
  "closed",
  "prevented",
] as const;
export type ProviderDisputeStatus = (typeof PROVIDER_DISPUTE_STATUSES)[number];

export interface GatewayCallOptions {
  readonly signal?: AbortSignal | undefined;
}

export interface CreateAccountInput {
  readonly contactEmail: string;
  readonly displayName: string | null;
  readonly country: string;
  readonly entityType: "individual" | "company";
  readonly capabilities: readonly string[];
  /** Needed to pay out to mobile money, or to a bank outside Nigeria. */
  readonly internationalPayouts: boolean;
}

export interface ProviderAccount {
  readonly id: string;
  /** Capability name → status. */
  readonly capabilities: Readonly<Record<string, string>>;
  readonly requirementsDue: boolean;
}

export interface AccountLinkInput {
  readonly type: "onboarding" | "update";
  readonly returnUrl: string;
  readonly refreshUrl: string;
}

export interface ProviderLink {
  readonly url: string;
  readonly expiresAt: Date;
}

export interface CheckoutInput {
  readonly amount: number;
  readonly currency: CurrencyCode;
  /** Left out of the request when 0. */
  readonly platformFee: number;
  readonly paymentMethodTypes: readonly string[];
  readonly customer: { readonly email: string; readonly name: string | null };
  readonly reference: string;
  readonly metadata: Readonly<Record<string, string>>;
  readonly successUrl: string;
  readonly cancelUrl: string;
  readonly expiresInMinutes: number;
}

export interface ProviderCheckout {
  readonly id: string;
  readonly status: ProviderCheckoutStatus;
  /** Bachs returns the URL only when the session is created. */
  readonly url: string | null;
  readonly expiresAt: Date | null;
  readonly reference: string | null;
  readonly chargeId: string | null;
}

export interface OpenedCheckout extends ProviderCheckout {
  readonly url: string;
  readonly expiresAt: Date;
}

export interface ProviderCharge {
  readonly id: string;
  readonly status: string;
  readonly currency: CurrencyCode;
  readonly amount: number;
  readonly amountPaid: number | null;
  readonly paymentMethod: string | null;
  readonly checkoutId: string | null;
  readonly reference: string | null;
  readonly refundIds: readonly string[];
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly completedAt: Date | null;
}

export interface ProviderRefund {
  readonly id: string;
  readonly chargeId: string;
  readonly status: ProviderRefundStatus;
  /** What was refunded, or what was requested until that is known. */
  readonly amount: number;
  readonly currency: CurrencyCode;
  readonly completedAt: Date | null;
}

export interface ProviderDispute {
  readonly id: string;
  readonly chargeId: string | null;
  readonly status: ProviderDisputeStatus;
  readonly amount: number;
  readonly currency: CurrencyCode;
  readonly chargeAmount: number | null;
  readonly chargeCurrency: CurrencyCode | null;
  readonly reason: string | null;
  readonly responseDeadlineAt: Date | null;
  readonly updatedAt: Date;
}

export abstract class PaymentsGateway {
  abstract createAccount(
    input: CreateAccountInput,
    idempotencyKey: string,
    options?: GatewayCallOptions,
  ): Promise<ProviderAccount>;

  abstract getAccount(accountId: string, options?: GatewayCallOptions): Promise<ProviderAccount>;

  abstract createAccountLink(
    accountId: string,
    input: AccountLinkInput,
    options?: GatewayCallOptions,
  ): Promise<ProviderLink>;

  abstract createLoginLink(
    accountId: string,
    options?: GatewayCallOptions,
  ): Promise<{ url: string }>;

  abstract createCheckoutSession(
    accountId: string,
    input: CheckoutInput,
    idempotencyKey: string,
    options?: GatewayCallOptions,
  ): Promise<OpenedCheckout>;

  abstract getCheckoutSession(
    accountId: string,
    checkoutId: string,
    options?: GatewayCallOptions,
  ): Promise<ProviderCheckout>;

  abstract getCharge(
    accountId: string,
    chargeId: string,
    options?: GatewayCallOptions,
  ): Promise<ProviderCharge>;

  abstract getRefund(
    accountId: string,
    refundId: string,
    options?: GatewayCallOptions,
  ): Promise<ProviderRefund>;

  abstract listRefunds(
    accountId: string,
    input: { limit: number },
    options?: GatewayCallOptions,
  ): Promise<ProviderRefund[]>;

  abstract getDispute(
    accountId: string,
    disputeId: string,
    options?: GatewayCallOptions,
  ): Promise<ProviderDispute>;

  abstract listDisputes(
    accountId: string,
    input: { from: Date },
    options?: GatewayCallOptions,
  ): Promise<ProviderDispute[]>;
}

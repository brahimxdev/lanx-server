import { z } from "zod";
import { type CurrencyCode, isCurrencyCode } from "@/core/reference/currencies.js";
import { fromDecimalAmount } from "./decimal-amount.js";
import {
  type OpenedCheckout,
  PROVIDER_CHECKOUT_STATUSES,
  PROVIDER_DISPUTE_STATUSES,
  type ProviderAccount,
  type ProviderCharge,
  type ProviderCheckout,
  type ProviderDispute,
  type ProviderLink,
  type ProviderRefund,
} from "./payments-gateway.js";

const HAS_OFFSET = /(?:z|[+-]\d{2}:?\d{2})$/i;

// Bachs documents UTC; without an offset, Date would read the server's own zone.
const timestamp = z.string().transform((value, ctx) => {
  const date = new Date(HAS_OFFSET.test(value) ? value : `${value}Z`);
  if (!Number.isNaN(date.getTime())) return date;
  ctx.addIssue({ code: "custom", message: "Invalid timestamp" });
  return z.NEVER;
});

const currency = z
  .string()
  .refine((code): code is CurrencyCode => isCurrencyCode(code), "Unknown currency");

const id = z.string().min(1);

export const accountSchema = z
  .object({
    id,
    capabilities: z.record(z.string(), z.object({ status: z.string() })).nullish(),
    requirements: z
      .object({
        currently_due: z.array(z.unknown()).nullish(),
        past_due: z.array(z.unknown()).nullish(),
      })
      .nullish(),
  })
  .transform((account): ProviderAccount => ({
    id: account.id,
    capabilities: Object.fromEntries(
      Object.entries(account.capabilities ?? {}).map(([name, { status }]) => [name, status]),
    ),
    requirementsDue:
      (account.requirements?.currently_due ?? []).length > 0 ||
      (account.requirements?.past_due ?? []).length > 0,
  }));

export const accountLinkSchema = z
  .object({ url: z.url(), expires_at: timestamp })
  .transform((link): ProviderLink => ({ url: link.url, expiresAt: link.expires_at }));

export const loginLinkSchema = z.object({ url: z.url() });

export const openedCheckoutSchema = z
  .object({
    checkout_id: id,
    checkout_url: z.url(),
    status: z.enum(PROVIDER_CHECKOUT_STATUSES),
    expires_at: timestamp,
    reference: z.string().nullish(),
  })
  .transform((checkout): OpenedCheckout => ({
    id: checkout.checkout_id,
    status: checkout.status,
    url: checkout.checkout_url,
    expiresAt: checkout.expires_at,
    reference: checkout.reference ?? null,
    chargeId: null,
  }));

export const checkoutSchema = z
  .object({
    checkout_id: id,
    checkout_url: z.url().nullish(),
    status: z.enum(PROVIDER_CHECKOUT_STATUSES),
    expires_at: timestamp.nullish(),
    reference: z.string().nullish(),
    charge: z.object({ payment_id: id }).nullish(),
  })
  .transform((checkout): ProviderCheckout => ({
    id: checkout.checkout_id,
    status: checkout.status,
    url: checkout.checkout_url ?? null,
    expiresAt: checkout.expires_at ?? null,
    reference: checkout.reference ?? null,
    chargeId: checkout.charge?.payment_id ?? null,
  }));

export const chargeSchema = z
  .object({
    payment_id: id,
    status: z.string(),
    currency,
    amount: z.string(),
    amount_paid: z.string().nullish(),
    payment_method: z.string().nullish(),
    checkout_id: z.string().nullish(),
    reference: z.string().nullish(),
    refunds: z.array(id).nullish(),
    created_at: timestamp,
    updated_at: timestamp,
    completed_at: timestamp.nullish(),
  })
  .transform((charge): ProviderCharge => ({
    id: charge.payment_id,
    status: charge.status,
    currency: charge.currency,
    amount: fromDecimalAmount(charge.amount, charge.currency),
    amountPaid: optionalAmount(charge.amount_paid, charge.currency),
    paymentMethod: charge.payment_method ?? null,
    checkoutId: charge.checkout_id ?? null,
    reference: charge.reference ?? null,
    refundIds: charge.refunds ?? [],
    createdAt: charge.created_at,
    updatedAt: charge.updated_at,
    completedAt: charge.completed_at ?? null,
  }));

export const refundSchema = z
  .object({
    refund_id: id,
    charge_id: id,
    status: z.enum(["processing", "success", "failed"]),
    requested_amount: z.string(),
    refunded_amount: z.string().nullish(),
    currency,
    completed_at: timestamp.nullish(),
  })
  .transform((refund): ProviderRefund => ({
    id: refund.refund_id,
    chargeId: refund.charge_id,
    status: refund.status === "success" ? "succeeded" : refund.status,
    amount: fromDecimalAmount(refund.refunded_amount ?? refund.requested_amount, refund.currency),
    currency: refund.currency,
    completedAt: refund.completed_at ?? null,
  }));

export const disputeSchema = z
  .object({
    dispute_id: id,
    charge_id: z.string().nullish(),
    status: z.enum(PROVIDER_DISPUTE_STATUSES),
    amount: z.string(),
    currency,
    charge_amount: z.string().nullish(),
    charge_currency: currency.nullish(),
    reason: z.string().nullish(),
    response_deadline_at: timestamp.nullish(),
    updated_at: timestamp,
  })
  .transform((dispute): ProviderDispute => ({
    id: dispute.dispute_id,
    chargeId: dispute.charge_id ?? null,
    status: dispute.status,
    amount: fromDecimalAmount(dispute.amount, dispute.currency),
    currency: dispute.currency,
    chargeAmount: dispute.charge_currency
      ? optionalAmount(dispute.charge_amount, dispute.charge_currency)
      : null,
    chargeCurrency: dispute.charge_currency ?? null,
    reason: dispute.reason ?? null,
    responseDeadlineAt: dispute.response_deadline_at ?? null,
    updatedAt: dispute.updated_at,
  }));

export const refundListSchema = z.object({ items: z.array(refundSchema) });
export const disputeListSchema = z.object({
  total: z.number().int(),
  items: z.array(disputeSchema),
});

export const errorBodySchema = z.object({ error_code: z.string().regex(/^\w{1,100}$/) });

const optionalAmount = (value: string | null | undefined, code: CurrencyCode): number | null =>
  value === null || value === undefined ? null : fromDecimalAmount(value, code);

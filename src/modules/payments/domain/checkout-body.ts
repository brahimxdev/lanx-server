import type { CheckoutInput } from "@/core/bachs/index.js";
import { applyRateBps } from "@/core/money/index.js";
import type { CurrencyCode } from "@/core/reference/currencies.js";

export const CHECKOUT_LIFETIME_MINUTES = 60;

export const checkoutReference = (invoiceId: string, attempt: number): string =>
  `lanx-inv-${invoiceId}-${attempt}`;

export const checkoutIdempotencyKey = (invoiceId: string, attempt: number): string =>
  `checkout-${invoiceId}-${attempt}`;

export const platformFeeFor = (amount: number, feeBps: number): number =>
  applyRateBps(amount, feeBps);

export interface CheckoutBodySource {
  readonly checkout: {
    readonly amount: number;
    readonly currency: string;
    readonly platformFee: number;
    readonly reference: string;
  };
  readonly invoice: {
    readonly id: string;
    readonly ownerId: string;
    readonly number: string;
    readonly clientSnapshot: { readonly email: string; readonly displayName: string } | null;
  };
  readonly paymentMethodTypes: readonly string[];
  readonly invoiceUrl: string;
}

// No clock or randomness: a retry must send the same bytes, or Bachs refuses its idempotency key.
export const checkoutBody = ({
  checkout,
  invoice,
  paymentMethodTypes,
  invoiceUrl,
}: CheckoutBodySource): CheckoutInput => {
  if (!invoice.clientSnapshot) throw new Error(`Invoice ${invoice.id} has no client snapshot`);
  return {
    amount: checkout.amount,
    currency: checkout.currency as CurrencyCode,
    platformFee: checkout.platformFee,
    paymentMethodTypes,
    customer: {
      email: invoice.clientSnapshot.email,
      name: invoice.clientSnapshot.displayName,
    },
    reference: checkout.reference,
    metadata: { invoiceId: invoice.id, ownerId: invoice.ownerId, invoiceNumber: invoice.number },
    successUrl: `${invoiceUrl}?paid=1`,
    cancelUrl: invoiceUrl,
    expiresInMinutes: CHECKOUT_LIFETIME_MINUTES,
  };
};

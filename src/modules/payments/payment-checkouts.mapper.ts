import type { OpenCheckout, PaymentOptions } from "./payment-checkouts.service.js";
import type { CheckoutResponse, PaymentOptionsResponse } from "./payments.schemas.js";

export const toPaymentOptionsResponse = ({
  invoice,
  methods,
}: PaymentOptions): PaymentOptionsResponse => ({
  payable: methods.length > 0,
  amountDue: invoice.amountDue,
  currency: invoice.currency,
  methods: methods.map(({ method }) => method),
});

export const toCheckoutResponse = ({ url, expiresAt }: OpenCheckout): CheckoutResponse => ({
  url,
  expiresAt: expiresAt.toISOString(),
});

import { defineModuleErrors } from "@/core/errors/index.js";

export const PaymentsErrors = defineModuleErrors("PAYMENT", {
  PAYMENT_UNAVAILABLE: {
    status: 409,
    title: "Online payment unavailable",
    detail: "This invoice can't be paid online.",
  },
  PAYMENT_CHECKOUT_IN_PROGRESS: {
    status: 409,
    title: "Checkout in progress",
    detail: "A checkout for this invoice is being created. Try again in a few seconds.",
  },
  PAYMENT_AMOUNT_UNSUPPORTED: {
    status: 422,
    title: "Payment amount not supported",
    detail: "This amount is below the minimum or over the limit for an online payment.",
  },
  PAYMENT_ACCOUNT_REFUSED: {
    status: 422,
    title: "Payment account refused",
    detail: "A payment account can't be created for this country and entity type.",
  },
  PAYMENT_NOT_REMOVABLE: {
    status: 409,
    title: "Payment can't be removed",
    detail: "Only a payment recorded by hand can be removed.",
  },
});

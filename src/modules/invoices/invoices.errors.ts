import { defineModuleErrors } from "@/core/errors/index.js";

export const InvoicesErrors = defineModuleErrors("INVOICE", {
  INVOICE_INVALID_STATE: {
    status: 409,
    title: "Invoice in the wrong state",
    detail: "This action isn't allowed in the invoice's current state.",
  },
  INVOICE_TERMS_LOCKED: {
    status: 409,
    title: "Invoice terms locked",
    detail: "The client and currency of a milestone invoice come from its project.",
  },
  INVOICE_NOT_SENDABLE: {
    status: 422,
    title: "Invoice not sendable",
    detail: "Fix the listed problems before sending this invoice.",
  },
  INVOICE_HAS_PAYMENTS: {
    status: 409,
    title: "Invoice has payments",
    detail: "Remove the recorded payments before voiding this invoice.",
  },
  INVOICE_PDF_NOT_READY: {
    status: 409,
    title: "Invoice PDF not ready",
    detail: "The invoice PDF isn't ready yet. Try again shortly.",
  },
  INVOICE_AMOUNT_DUE_EXCEEDED: {
    status: 422,
    title: "Amount due exceeded",
    detail: "The payment is more than the amount due on this invoice.",
  },
});

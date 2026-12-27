import { describe, expect, it } from "vitest";
import { InvoicesErrors } from "../invoices.errors.js";

describe("InvoicesErrors", () => {
  it("has the TRD §6 codes and statuses", () => {
    expect(
      Object.fromEntries(Object.values(InvoicesErrors).map(({ code, status }) => [code, status])),
    ).toEqual({
      INVOICE_INVALID_STATE: 409,
      INVOICE_TERMS_LOCKED: 409,
      INVOICE_NOT_SENDABLE: 422,
      INVOICE_HAS_PAYMENTS: 409,
      INVOICE_PDF_NOT_READY: 409,
      INVOICE_AMOUNT_DUE_EXCEEDED: 422,
    });
  });
});

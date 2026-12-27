import { describe, expect, it } from "vitest";
import { INVOICE_STATUSES } from "../domain/invoice-status.js";
import { isInvoiceLinkActive } from "../domain/public-link.js";

describe("isInvoiceLinkActive", () => {
  it("is active while open or paid", () => {
    expect(
      INVOICE_STATUSES.filter((status) =>
        isInvoiceLinkActive({ status, publicTokenRevokedAt: null }),
      ),
    ).toEqual(["open", "paid"]);
  });

  it.each(INVOICE_STATUSES)("is inactive once revoked (%s)", (status) => {
    expect(isInvoiceLinkActive({ status, publicTokenRevokedAt: new Date() })).toBe(false);
  });
});

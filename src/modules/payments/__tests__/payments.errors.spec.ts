import { describe, expect, it } from "vitest";
import { PaymentsErrors } from "../payments.errors.js";

describe("PaymentsErrors", () => {
  it("has the TRD §6 codes and statuses", () => {
    expect(
      Object.fromEntries(Object.values(PaymentsErrors).map(({ code, status }) => [code, status])),
    ).toEqual({
      PAYMENT_UNAVAILABLE: 409,
      PAYMENT_CHECKOUT_IN_PROGRESS: 409,
      PAYMENT_AMOUNT_UNSUPPORTED: 422,
      PAYMENT_ACCOUNT_REFUSED: 422,
      PAYMENT_NOT_REMOVABLE: 409,
    });
  });
});

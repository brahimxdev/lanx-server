import { describe, expect, it } from "vitest";
import {
  checkoutBody,
  type CheckoutBodySource,
  checkoutIdempotencyKey,
  checkoutReference,
  platformFeeFor,
} from "../domain/checkout-body.js";

const source: CheckoutBodySource = {
  checkout: { amount: 125_000, currency: "USD", platformFee: 1_250, reference: "lanx-inv-i1-2" },
  invoice: {
    id: "i1",
    ownerId: "o1",
    number: "INV-0042",
    clientSnapshot: { email: "ada@acme.example", displayName: "Acme Ltd" },
  },
  paymentMethodTypes: ["USD_CARD", "CRYPTO"],
  invoiceUrl: "https://app.example.test/p/invoices/tok",
};

describe("checkoutBody", () => {
  it("builds the whole session from the row, the invoice and the link", () => {
    expect(checkoutBody(source)).toEqual({
      amount: 125_000,
      currency: "USD",
      platformFee: 1_250,
      paymentMethodTypes: ["USD_CARD", "CRYPTO"],
      customer: { email: "ada@acme.example", name: "Acme Ltd" },
      reference: "lanx-inv-i1-2",
      metadata: { invoiceId: "i1", ownerId: "o1", invoiceNumber: "INV-0042" },
      successUrl: "https://app.example.test/p/invoices/tok?paid=1",
      cancelUrl: "https://app.example.test/p/invoices/tok",
      expiresInMinutes: 60,
    });
  });

  it("is byte for byte the same on a retry", () => {
    expect(JSON.stringify(checkoutBody(source))).toBe(JSON.stringify(checkoutBody(source)));
  });

  it("refuses an invoice that was never sent", () => {
    const invoice = { ...source.invoice, clientSnapshot: null };
    expect(() => checkoutBody({ ...source, invoice })).toThrow("no client snapshot");
  });
});

describe("checkout identifiers", () => {
  it("come from the invoice and the attempt", () => {
    expect(checkoutReference("i1", 3)).toBe("lanx-inv-i1-3");
    expect(checkoutIdempotencyKey("i1", 3)).toBe("checkout-i1-3");
  });
});

describe("platformFeeFor", () => {
  it.each([
    [125_000, 0, 0],
    [125_000, 100, 1_250],
    [50, 100, 0],
    [150, 100, 2],
    [1, 5_000, 0],
  ])("%d at %d bps is %d", (amount, bps, fee) => {
    expect(platformFeeFor(amount, bps)).toBe(fee);
  });

  it.each([1, 2, 3, 5, 99, 1_000_000_000_000_000])(
    "stays below %d at the highest rate",
    (amount) => {
      expect(platformFeeFor(amount, 5_000)).toBeLessThan(amount);
    },
  );
});

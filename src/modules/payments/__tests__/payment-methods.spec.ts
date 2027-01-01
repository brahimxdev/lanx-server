import { describe, expect, it } from "vitest";
import { canCollect, collectableCurrencies, paymentMethodsFor } from "../domain/payment-methods.js";

const active = (...names: string[]) => Object.fromEntries(names.map((name) => [name, "active"]));
const MOMO = ["GHS", "KES", "TZS", "UGX", "XAF", "XOF", "RWF", "ZMW"] as const;

describe("collectableCurrencies", () => {
  it.each([
    ["usd_card_payments", ["USD", "GBP", "EUR", "CAD", "AUD"]],
    ["crypto_payments", ["USD"]],
    ["ngn_card_payments", ["NGN"]],
    ["ngn_bank_transfer_payments", ["NGN"]],
    ["mobile_money_payments", [...MOMO]],
    ["payouts", []],
    ["card_collection", []],
  ])("%s collects %j", (capability, currencies) => {
    expect(collectableCurrencies(active(capability))).toEqual(currencies);
    expect(canCollect(active(capability))).toBe(currencies.length > 0);
  });

  it("lists each currency once", () => {
    expect(
      collectableCurrencies(active("usd_card_payments", "crypto_payments", "ngn_card_payments")),
    ).toEqual(["USD", "GBP", "EUR", "CAD", "AUD", "NGN"]);
  });

  it.each(["pending", "restricted", "unsupported", "rejected", "unrequested"])(
    "ignores a capability that is %s",
    (status) => {
      expect(collectableCurrencies({ usd_card_payments: status })).toEqual([]);
      expect(canCollect({ usd_card_payments: status })).toBe(false);
    },
  );
});

describe("paymentMethodsFor", () => {
  const all = active(
    "usd_card_payments",
    "crypto_payments",
    "ngn_card_payments",
    "ngn_bank_transfer_payments",
    "mobile_money_payments",
  );

  it("offers card and crypto for USD, and only card for the other card currencies", () => {
    const card = { method: "card", providerType: "USD_CARD" };
    expect(paymentMethodsFor("USD", all)).toEqual([
      card,
      { method: "crypto", providerType: "CRYPTO" },
    ]);
    for (const currency of ["GBP", "EUR", "CAD", "AUD"] as const) {
      expect(paymentMethodsFor(currency, all)).toEqual([card]);
    }
  });

  it("offers card and bank transfer for NGN", () => {
    expect(paymentMethodsFor("NGN", all)).toEqual([
      { method: "card", providerType: "NGN_CARD" },
      { method: "bank_transfer", providerType: "NGN_BANK_TRANSFER" },
    ]);
  });

  it.each(MOMO)("offers mobile money for %s", (currency) => {
    expect(paymentMethodsFor(currency, all)).toEqual([
      { method: "mobile_money", providerType: `MOMO_${currency}` },
    ]);
  });

  it.each(["MWK", "JPY"] as const)("offers nothing for %s", (currency) => {
    expect(paymentMethodsFor(currency, all)).toEqual([]);
  });

  it("offers only what is active", () => {
    expect(paymentMethodsFor("USD", active("crypto_payments"))).toEqual([
      { method: "crypto", providerType: "CRYPTO" },
    ]);
    expect(paymentMethodsFor("USD", {})).toEqual([]);
  });
});

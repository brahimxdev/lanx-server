import { describe, expect, it } from "vitest";
import type { CurrencyCode } from "@/core/reference/currencies.js";
import { BachsRequestRefusedError, isAmountRefusal } from "./bachs.errors.js";

describe("isAmountRefusal", () => {
  it.each<[string | undefined, number, CurrencyCode, boolean]>([
    ["DEPOSIT_LIMIT_EXCEEDED", 900_000, "USD", true],
    ["VALIDATION_ERROR", 99, "USD", true],
    ["VALIDATION_ERROR", 100, "USD", false],
    ["VALIDATION_ERROR", 9_999, "NGN", true],
    ["VALIDATION_ERROR", 10_000, "NGN", false],
    ["VALIDATION_ERROR", 1, "GBP", false],
    ["CHECKOUT_ERROR", 50, "USD", false],
    [undefined, 50, "USD", false],
  ])("%s for %d %s: %s", (errorCode, amount, currency, expected) => {
    const error = new BachsRequestRefusedError({ operation: "POST /x", status: 400, errorCode });
    expect(isAmountRefusal(error, { amount, currency })).toBe(expected);
  });
});

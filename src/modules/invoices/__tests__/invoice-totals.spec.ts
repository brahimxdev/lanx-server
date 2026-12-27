import { describe, expect, it } from "vitest";
import { formatMoney, MoneyRangeError } from "@/core/money/index.js";
import type { CurrencyCode } from "@/core/reference/currencies.js";
import { computeLines, computeTotals } from "../domain/invoice-totals.js";

describe("computeLines", () => {
  it("rounds quantity × unit amount half-even, from numbers or numeric strings", () => {
    expect(
      computeLines([
        { quantity: 1, unitAmount: 50000 },
        { quantity: "2.000", unitAmount: 1500 },
        { quantity: "0.125", unitAmount: 100 },
        { quantity: 0.375, unitAmount: 100 },
      ]),
    ).toEqual([50000, 3000, 12, 38]);
  });

  it("refuses a quantity with more than 3 decimals", () => {
    expect(() => computeLines([{ quantity: "1.0001", unitAmount: 100 }])).toThrow(MoneyRangeError);
  });
});

describe("computeTotals", () => {
  it("matches the TRD §6 example", () => {
    expect(computeTotals({ lineAmounts: [50000, 3000], discount: 0, taxRateBps: 750 })).toEqual({
      subtotal: 53000,
      taxable: 53000,
      tax: 3975,
      total: 56975,
    });
  });

  it("allows a discount equal to the subtotal", () => {
    expect(computeTotals({ lineAmounts: [5000, 5000], discount: 10000, taxRateBps: 750 })).toEqual({
      subtotal: 10000,
      taxable: 0,
      tax: 0,
      total: 0,
    });
  });

  it("is all zeros with no lines", () => {
    expect(computeTotals({ lineAmounts: [], discount: 0, taxRateBps: 1000 })).toEqual({
      subtotal: 0,
      taxable: 0,
      tax: 0,
      total: 0,
    });
  });

  it.each([
    [1, 5000, 0],
    [3, 5000, 2],
    [5, 5000, 2],
    [7, 5000, 4],
    [20, 750, 2],
    [60, 750, 4],
  ])("rounds the tax on %i at %i bps half-even to %i", (taxable, bps, tax) => {
    expect(computeTotals({ lineAmounts: [taxable], discount: 0, taxRateBps: bps }).tax).toBe(tax);
  });

  it.each<[CurrencyCode, number, number, string]>([
    ["JPY", 1001, 1076, "¥1,076"],
    ["USD", 100100, 107608, "$1,076.08"],
    ["KWD", 1001000, 1076075, "KWD 1,076.075"],
  ])("rounds to the minor unit of %s", (currency, unitAmount, total, formatted) => {
    const totals = computeTotals({
      lineAmounts: computeLines([{ quantity: 1, unitAmount }]),
      discount: 0,
      taxRateBps: 750,
    });
    expect(totals.total).toBe(total);
    expect(formatMoney(totals.total, currency).replace(/\u00a0/g, " ")).toBe(formatted);
  });

  it("refuses a subtotal over MAX_MINOR_AMOUNT", () => {
    expect(() =>
      computeTotals({ lineAmounts: [1_000_000_000_000_000, 1], discount: 0, taxRateBps: 0 }),
    ).toThrow(MoneyRangeError);
  });
});

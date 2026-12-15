import { describe, expect, it } from "vitest";
import { MoneyRangeError } from "@/core/money/index.js";
import { computeLines, computeTotals } from "../domain/proposal-totals.js";

describe("computeLines", () => {
  it("rounds quantity × unit amount half-even, from numbers or numeric strings", () => {
    expect(
      computeLines([
        { quantity: 1, unitAmount: 150000 },
        { quantity: "2.000", unitAmount: 25000 },
        { quantity: "0.125", unitAmount: 100 },
        { quantity: 0.375, unitAmount: 100 },
      ]),
    ).toEqual([150000, 50000, 12, 38]);
  });

  it("refuses a quantity with more than 3 decimals", () => {
    expect(() => computeLines([{ quantity: "1.0001", unitAmount: 100 }])).toThrow(MoneyRangeError);
  });
});

describe("computeTotals", () => {
  it("matches the TRD §6 example", () => {
    const lineAmounts = computeLines([
      { quantity: 1, unitAmount: 150000 },
      { quantity: "2.000", unitAmount: 25000 },
    ]);

    expect(computeTotals({ lineAmounts, discount: 10000, taxRateBps: 750 })).toEqual({
      subtotal: 200000,
      taxable: 190000,
      tax: 14250,
      total: 204250,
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
    [10, 5000, 5],
    [30, 5000, 15],
    [50, 5000, 25],
    [1, 5000, 0],
    [3, 5000, 2],
  ])("rounds the tax on %i at %i bps half-even to %i", (taxable, bps, tax) => {
    expect(computeTotals({ lineAmounts: [taxable], discount: 0, taxRateBps: bps }).tax).toBe(tax);
  });

  it("refuses a subtotal over MAX_MINOR_AMOUNT", () => {
    expect(() =>
      computeTotals({
        lineAmounts: [1_000_000_000_000_000, 1],
        discount: 0,
        taxRateBps: 0,
      }),
    ).toThrow(MoneyRangeError);
  });
});

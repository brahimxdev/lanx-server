import { describe, expect, it } from "vitest";
import {
  MAX_MINOR_AMOUNT,
  MoneyRangeError,
  applyRateBps,
  formatMoney,
  isValidQuantity,
  lineAmount,
  parseQuantity,
  roundHalfEven,
  sumMinor,
} from "./money.js";

describe("roundHalfEven", () => {
  it.each([
    [5n, 2n, 2n],
    [7n, 2n, 4n],
    [-5n, 2n, -2n],
    [-7n, 2n, -4n],
    [5n, -2n, -2n],
    [1n, 3n, 0n],
    [2n, 3n, 1n],
    [-2n, 3n, -1n],
    [15n, 10n, 2n],
    [25n, 10n, 2n],
    [26n, 10n, 3n],
    [0n, 7n, 0n],
  ])("%s / %s = %s", (numerator, denominator, expected) => {
    expect(roundHalfEven(numerator, denominator)).toBe(expected);
  });

  it("rejects a zero denominator", () => {
    expect(() => roundHalfEven(1n, 0n)).toThrow(MoneyRangeError);
  });
});

describe("parseQuantity", () => {
  it.each([
    [0.001, 1n],
    [12.5, 12_500n],
    [1, 1000n],
    ["0.001", 1n],
    ["12.5", 12_500n],
    ["7", 7000n],
    [999_999_999.999, 999_999_999_999n],
    ["999999999.999", 999_999_999_999n],
  ])("%s → %s thousandths", (input, expected) => {
    expect(parseQuantity(input)).toBe(expected);
  });

  it.each([
    0,
    -1,
    1.0001,
    0.1 + 0.2,
    1e10,
    1_000_000_000,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    "0",
    "0.000",
    "-1",
    "1.0001",
    "1e3",
    "1000000000",
    " 1",
    "",
    ".5",
  ])("rejects %s", (input) => {
    expect(() => parseQuantity(input)).toThrow(MoneyRangeError);
    expect(isValidQuantity(input)).toBe(false);
  });
});

describe("lineAmount", () => {
  it.each([
    [4000, 12.5, 50_000],
    [333, "0.001", 0],
    [1, 0.5, 0],
    [3, 0.5, 2],
    [5, 0.5, 2],
    [7, 0.5, 4],
    [1000, 3, 3000],
    [1, 999_999_999.999, 1_000_000_000],
    [1_000_000, 999_999_999.999, 999_999_999_999_000],
  ])("%s × %s = %s", (unit, qty, expected) => {
    expect(lineAmount(unit, qty)).toBe(expected);
  });

  it("is the same for 0-, 2- and 3-decimal currencies, since it is in minor units", () => {
    expect(lineAmount(1500, 2)).toBe(3000);
    expect(lineAmount(1234, "1.5")).toBe(1851);
    expect(lineAmount(12_345, 0.25)).toBe(3086);
  });

  it("throws MoneyRangeError on overflow", () => {
    expect(() => lineAmount(MAX_MINOR_AMOUNT, 2)).toThrow(MoneyRangeError);
    expect(() => lineAmount(2_000_000, 999_999_999.999)).toThrow(MoneyRangeError);
  });

  it("rejects a non-integer unit amount", () => {
    expect(() => lineAmount(10.5, 1)).toThrow(MoneyRangeError);
  });
});

describe("applyRateBps", () => {
  it.each([
    [190_000, 0, 0],
    [190_000, 750, 14_250],
    [190_000, 10_000, 190_000],
    [5, 1000, 0],
    [15, 1000, 2],
    [25, 1000, 2],
  ])("%s at %s bps = %s", (amount, bps, expected) => {
    expect(applyRateBps(amount, bps)).toBe(expected);
  });

  it("throws MoneyRangeError on overflow", () => {
    expect(() => applyRateBps(MAX_MINOR_AMOUNT, 20_000)).toThrow(MoneyRangeError);
  });

  it("rejects fractional basis points", () => {
    expect(() => applyRateBps(100, 7.5)).toThrow(MoneyRangeError);
  });
});

describe("sumMinor", () => {
  it("adds exactly", () => {
    expect(sumMinor([])).toBe(0);
    expect(sumMinor([1, 2, 3])).toBe(6);
    expect(sumMinor([MAX_MINOR_AMOUNT - 1, 1])).toBe(MAX_MINOR_AMOUNT);
    expect(sumMinor([500, -200])).toBe(300);
  });

  it("throws MoneyRangeError on overflow", () => {
    expect(() => sumMinor([MAX_MINOR_AMOUNT, 1])).toThrow(MoneyRangeError);
    expect(() => sumMinor([MAX_MINOR_AMOUNT + 1])).toThrow(MoneyRangeError);
  });
});

describe("formatMoney", () => {
  it("formats by the currency's minor units", () => {
    expect(formatMoney(204_250, "USD")).toBe("$2,042.50");
    expect(formatMoney(1000, "JPY")).toBe("¥1,000");
    expect(formatMoney(1234, "KWD")).toBe("KWD 1.234");
    expect(formatMoney(5, "USD")).toBe("$0.05");
    expect(formatMoney(0, "KWD")).toBe("KWD 0.000");
    expect(formatMoney(-150, "USD")).toBe("-$1.50");
  });

  it("is exact at the maximum amount", () => {
    expect(formatMoney(MAX_MINOR_AMOUNT, "USD")).toBe("$10,000,000,000,000.00");
  });

  it("uses the locale", () => {
    expect(formatMoney(204_250, "EUR", "de")).toBe("2.042,50 €");
  });
});

import { MAX_MINOR_AMOUNT, MoneyRangeError } from "@/core/money/index.js";
import { fromDecimalAmount, toDecimalAmount } from "./decimal-amount.js";

describe("decimal amounts", () => {
  it.each([
    ["UGX", 5000, "5000"],
    ["UGX", 0, "0"],
    ["USD", 4200, "42.00"],
    ["USD", 5, "0.05"],
    ["USD", 0, "0.00"],
    ["USD", MAX_MINOR_AMOUNT, "10000000000000.00"],
    ["KWD", 1234, "1.234"],
    ["KWD", 7, "0.007"],
  ] as const)("converts %s %i to %s and back", (currency, minor, decimal) => {
    expect(toDecimalAmount(minor, currency)).toBe(decimal);
    expect(fromDecimalAmount(decimal, currency)).toBe(minor);
  });

  it.each([
    ["UGX", "5000.00", 5000],
    ["USD", "42", 4200],
    ["USD", "42.5", 4250],
    ["USD", "42.500000", 4250],
    ["KWD", "1.2340", 1234],
  ] as const)(
    "reads %s %s, whose missing or trailing digits are zeros",
    (currency, text, minor) => {
      expect(fromDecimalAmount(text, currency)).toBe(minor);
    },
  );

  it.each([
    ["UGX", "5000.5"],
    ["USD", "42.001"],
    ["KWD", "1.2345"],
  ] as const)("refuses %s %s, which has real extra precision", (currency, text) => {
    expect(() => fromDecimalAmount(text, currency)).toThrow(MoneyRangeError);
  });

  it.each(["", "-1.00", "1,000.00", "1e3", ".5", "5.", " 5", "10000000000000.01"])(
    "refuses %j",
    (text) => {
      expect(() => fromDecimalAmount(text, "USD")).toThrow(MoneyRangeError);
    },
  );

  it.each([-1, 1.5, Number.NaN, MAX_MINOR_AMOUNT + 1])("refuses to send %d", (minor) => {
    expect(() => toDecimalAmount(minor, "USD")).toThrow(MoneyRangeError);
  });
});

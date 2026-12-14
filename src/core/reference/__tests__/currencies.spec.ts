import { describe, expect, it } from "vitest";
import { CURRENCY_CODES, currencyMinorUnits, isCurrencyCode } from "../currencies.js";
import { CURRENCY_LIST } from "../reference.schemas.js";

describe("currencies", () => {
  it("lists each code once, three uppercase letters", () => {
    expect(new Set(CURRENCY_CODES).size).toBe(CURRENCY_CODES.length);
    for (const code of CURRENCY_CODES) expect(code).toMatch(/^[A-Z]{3}$/);
  });

  it.each(["NGN", "USD", "EUR", "GBP", "JPY", "KWD"])("accepts %s", (code) => {
    expect(isCurrencyCode(code)).toBe(true);
  });

  it.each(["usd", "US", "USDT", "XAU", "XDR", "XTS", "HRK", "BGN", "ZWL", ""])(
    "refuses %j",
    (code) => {
      expect(isCurrencyCode(code)).toBe(false);
    },
  );

  // ISO 4217, not ICU: IQD is 0 in ICU's cash rounding.
  it.each([
    ["USD", 2],
    ["NGN", 2],
    ["JPY", 0],
    ["KRW", 0],
    ["XOF", 0],
    ["KWD", 3],
    ["IQD", 3],
  ] as const)("%s has %i minor-unit digits", (code, digits) => {
    expect(currencyMinorUnits(code)).toBe(digits);
  });
});

describe("CURRENCY_LIST", () => {
  const entry = (code: string) => CURRENCY_LIST.data.find((c) => c.code === code);

  it("has every currency, with an English name and symbols", () => {
    expect(CURRENCY_LIST.data).toHaveLength(CURRENCY_CODES.length);
    for (const c of CURRENCY_LIST.data) {
      expect(c.name, c.code).not.toBe(c.code);
      expect(c.symbol, c.code).not.toBe("");
      expect(c.narrowSymbol, c.code).not.toBe("");
    }
  });

  it.each([
    ["NGN", "NGN", "₦"],
    ["GBP", "£", "£"],
    ["EUR", "€", "€"],
    ["USD", "$", "$"],
    ["CAD", "CA$", "$"],
  ])("%s: symbol %s, narrow symbol %s", (code, symbol, narrowSymbol) => {
    expect(entry(code)).toMatchObject({ symbol, narrowSymbol });
  });
});

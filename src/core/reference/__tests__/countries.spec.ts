import { describe, expect, it } from "vitest";
import { COUNTRY_CODES, defaultCurrencyFor, isCountryCode } from "../countries.js";
import { isCurrencyCode } from "../currencies.js";

describe("countries", () => {
  it("lists the 249 assigned ISO 3166-1 alpha-2 codes, once each", () => {
    expect(COUNTRY_CODES).toHaveLength(249);
    expect(new Set(COUNTRY_CODES).size).toBe(249);
  });

  it.each(["NG", "GB", "US", "DE", "AQ"])("accepts %s", (code) => {
    expect(isCountryCode(code)).toBe(true);
  });

  it.each(["UK", "EU", "XK", "ZZ", "ng", "Gb", "GBR", "G", ""])("refuses %j", (code) => {
    expect(isCountryCode(code)).toBe(false);
  });

  it("has an English name for every code", () => {
    const names = new Intl.DisplayNames(["en"], { type: "region" });
    for (const code of COUNTRY_CODES) expect(names.of(code), code).not.toBe(code);
  });

  it("gives every country but Antarctica a listed default currency", () => {
    for (const code of COUNTRY_CODES) {
      const currency = defaultCurrencyFor(code);
      if (code === "AQ") expect(currency).toBeNull();
      else expect(currency !== null && isCurrencyCode(currency), code).toBe(true);
    }
  });

  it.each([
    ["NG", "NGN"],
    ["GB", "GBP"],
    ["US", "USD"],
    ["DE", "EUR"],
    ["BG", "EUR"],
    ["CI", "XOF"],
    ["ZW", "USD"],
  ] as const)("pre-fills %s with %s", (country, currency) => {
    expect(defaultCurrencyFor(country)).toBe(currency);
  });
});

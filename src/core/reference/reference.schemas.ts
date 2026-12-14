import { z } from "zod";
import { COUNTRY_CODES, COUNTRY_DEFAULT_CURRENCY } from "./countries.js";
import { CURRENCY_CODES, CURRENCY_MINOR_UNITS } from "./currencies.js";
import { PROFESSION_CATEGORIES, PROFESSION_CODES, PROFESSIONS } from "./professions.js";

export const countryResponseSchema = z.object({
  code: z.string().length(2),
  /** English. Clients show names in the user's language with `Intl.DisplayNames`. */
  name: z.string(),
  /** A hint to pre-fill a document's currency; any currency is still allowed. */
  defaultCurrency: z.string().length(3).nullable(),
});
export type CountryResponse = z.infer<typeof countryResponseSchema>;

export const currencyResponseSchema = z.object({
  code: z.string().length(3),
  /** English. Clients show names in the user's language with `Intl.DisplayNames`. */
  name: z.string(),
  /** Unambiguous in English: `$` for USD, `CA$` for CAD, the code when there is no symbol. */
  symbol: z.string(),
  /** The local glyph (`₦`, `£`, `$`). Several currencies share some: show it next to a known code. */
  narrowSymbol: z.string(),
  /** Digits in the minor unit: amounts are integers in it (ADR-0004). */
  minorUnits: z.union([z.literal(0), z.literal(2), z.literal(3)]),
});
export type CurrencyResponse = z.infer<typeof currencyResponseSchema>;

export const countryListResponseSchema = z.object({ data: z.array(countryResponseSchema) });
export type CountryListResponse = z.infer<typeof countryListResponseSchema>;

export const currencyListResponseSchema = z.object({ data: z.array(currencyResponseSchema) });
export type CurrencyListResponse = z.infer<typeof currencyListResponseSchema>;

export const professionResponseSchema = z.object({
  /** Stable: store and compare this, never the label. */
  code: z.string(),
  /** English. */
  label: z.string(),
  /** The picker section: `development`, `design`, … `other`. */
  category: z.enum(PROFESSION_CATEGORIES),
});
export type ProfessionResponse = z.infer<typeof professionResponseSchema>;

export const professionListResponseSchema = z.object({ data: z.array(professionResponseSchema) });
export type ProfessionListResponse = z.infer<typeof professionListResponseSchema>;

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });
const currencyNames = new Intl.DisplayNames(["en"], { type: "currency" });

const currencySymbol = (code: string, currencyDisplay: "symbol" | "narrowSymbol"): string =>
  new Intl.NumberFormat("en", { style: "currency", currency: code, currencyDisplay })
    .formatToParts(0)
    .find((part) => part.type === "currency")?.value ?? code;

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, "en");

/** Built once at startup: the lists only change with a deploy. Sorted by English name. */
export const COUNTRY_LIST: CountryListResponse = {
  data: COUNTRY_CODES.map((code) => ({
    code,
    name: regionNames.of(code) ?? code,
    defaultCurrency: COUNTRY_DEFAULT_CURRENCY[code],
  })).sort(byName),
};

export const CURRENCY_LIST: CurrencyListResponse = {
  data: CURRENCY_CODES.map((code) => ({
    code,
    name: currencyNames.of(code) ?? code,
    symbol: currencySymbol(code, "symbol"),
    narrowSymbol: currencySymbol(code, "narrowSymbol"),
    minorUnits: CURRENCY_MINOR_UNITS[code],
  })).sort(byName),
};

/** Every profession, by category in `PROFESSION_CATEGORIES` order, then label. */
export const PROFESSION_LIST: ProfessionListResponse = {
  data: PROFESSION_CODES.map((code) => ({ code, ...PROFESSIONS[code] })).sort(
    (a, b) =>
      PROFESSION_CATEGORIES.indexOf(a.category) - PROFESSION_CATEGORIES.indexOf(b.category) ||
      a.label.localeCompare(b.label, "en"),
  ),
};

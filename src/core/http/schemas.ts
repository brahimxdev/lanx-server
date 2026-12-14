import { z } from "zod";
import { COUNTRY_CODES } from "../reference/countries.js";
import { CURRENCY_CODES } from "../reference/currencies.js";
import { PROFESSION_CODES } from "../reference/professions.js";

export const uuid = z.uuid();

export const countryCode = z.enum(COUNTRY_CODES, {
  error: "ISO 3166-1 alpha-2 country code, uppercase",
});

export const currencyCode = z.enum(CURRENCY_CODES, {
  error: "ISO 4217 currency code, uppercase",
});

export const professionCode = z.enum(PROFESSION_CODES, { error: "Unknown profession" });

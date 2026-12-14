import { z } from "zod";
import { COUNTRY_CODES } from "../reference/countries.js";
import { CURRENCY_CODES } from "../reference/currencies.js";
import { PROFESSION_CODES } from "../reference/professions.js";

export const uuid = z.uuid();

/** An assigned ISO 3166-1 alpha-2 code, uppercase: `GB`, not `gb` or `UK`. ADR-0016. */
export const countryCode = z.enum(COUNTRY_CODES, {
  error: "ISO 3166-1 alpha-2 country code, uppercase",
});

/** An active ISO 4217 code we can price in, uppercase. ADR-0004, ADR-0016. */
export const currencyCode = z.enum(CURRENCY_CODES, {
  error: "ISO 4217 currency code, uppercase",
});

/** A code from our profession list (`web_developer`, `other`). ADR-0016. */
export const professionCode = z.enum(PROFESSION_CODES, { error: "Unknown profession" });

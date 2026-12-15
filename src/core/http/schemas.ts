import { z } from "zod";
import { MAX_MINOR_AMOUNT, MAX_QUANTITY, isValidQuantity } from "../money/money.js";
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

export const minorAmount = z.number().int().min(0).max(MAX_MINOR_AMOUNT);

export const quantity = z
  .number()
  .gt(0)
  .max(MAX_QUANTITY)
  .multipleOf(0.001)
  // multipleOf tolerates float noise like 0.1 + 0.2; parseQuantity does not.
  .refine(isValidQuantity, "At most 3 decimals");

// Postgres has no year 0, so 0000-01-01 would pass Zod and fail the insert.
export const isoDate = z.iso
  .date({ error: "Date as YYYY-MM-DD" })
  .regex(/^(?!0000)/, "Year 0001 or later");

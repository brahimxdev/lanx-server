import ms, { type StringValue } from "ms";
import { z } from "zod";

const isValidDuration = (value: string): boolean => {
  try {
    const result = ms(value as StringValue);
    return typeof result === "number" && Number.isFinite(result) && result > 0;
  } catch {
    return false;
  }
};

/**
 * A duration env var such as "15m", "12h" or "7d".
 * Validated here, once, so the single cast to StringValue is justified
 * and "banana" is rejected at boot instead of failing later at sign time.
 */
export const duration = (fallback: StringValue) =>
  z
    .string()
    .default(fallback)
    .refine(isValidDuration, 'Expected a duration like "15m", "12h" or "7d"')
    .transform((value) => value as StringValue);

export const toMs = (value: StringValue): number => ms(value);
export const toSeconds = (value: StringValue): number => Math.floor(ms(value) / 1000);

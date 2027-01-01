import { MAX_MINOR_AMOUNT, MoneyRangeError } from "@/core/money/index.js";
import { type CurrencyCode, currencyMinorUnits } from "@/core/reference/currencies.js";

const DECIMAL_PATTERN = /^(\d+)(?:\.(\d+))?$/;

export const toDecimalAmount = (minor: number, currency: CurrencyCode): string => {
  if (!Number.isSafeInteger(minor) || minor < 0 || minor > MAX_MINOR_AMOUNT) {
    throw new MoneyRangeError("Amount must be a non-negative integer in range");
  }
  const digits = currencyMinorUnits(currency);
  if (digits === 0) return minor.toString();
  const padded = minor.toString().padStart(digits + 1, "0");
  return `${padded.slice(0, -digits)}.${padded.slice(-digits)}`;
};

export const fromDecimalAmount = (value: string, currency: CurrencyCode): number => {
  const match = DECIMAL_PATTERN.exec(value);
  if (!match) throw new MoneyRangeError("Amount must be a non-negative decimal string");
  const [, whole = "", fraction = ""] = match;
  const digits = currencyMinorUnits(currency);
  if (/[1-9]/.test(fraction.slice(digits))) {
    throw new MoneyRangeError(`Amount has more than ${digits} decimals for ${currency}`);
  }
  const minor = BigInt(whole + fraction.slice(0, digits).padEnd(digits, "0"));
  if (minor > BigInt(MAX_MINOR_AMOUNT)) {
    throw new MoneyRangeError(`Amount exceeds ${MAX_MINOR_AMOUNT} minor units`);
  }
  return Number(minor);
};

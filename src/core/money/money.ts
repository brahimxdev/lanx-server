import { type CurrencyCode, currencyMinorUnits } from "../reference/currencies.js";

export const MAX_MINOR_AMOUNT = 1_000_000_000_000_000;
export const MAX_QUANTITY = 999_999_999.999;

const MAX_MINOR = BigInt(MAX_MINOR_AMOUNT);
const QUANTITY_SCALE = 1000n;
const BPS_SCALE = 10_000n;
const QUANTITY_PATTERN = /^(\d{1,9})(?:\.(\d{1,3}))?$/;

export class MoneyRangeError extends RangeError {
  override readonly name = "MoneyRangeError";
}

const quantityThousandths = (q: number | string): bigint | null => {
  let text: string;
  if (typeof q === "number") {
    if (!Number.isFinite(q) || q <= 0 || q > MAX_QUANTITY) return null;
    text = q.toFixed(3);
    if (Number(text) !== q) return null;
  } else {
    text = q;
  }
  const match = QUANTITY_PATTERN.exec(text);
  if (!match) return null;
  const [, whole = "", fraction = ""] = match;
  const thousandths = BigInt(whole) * QUANTITY_SCALE + BigInt(fraction.padEnd(3, "0"));
  return thousandths > 0n ? thousandths : null;
};

const toBig = (amount: number): bigint => {
  if (!Number.isSafeInteger(amount)) throw new MoneyRangeError("Amount must be an integer");
  return checked(BigInt(amount));
};

const toMinor = (value: bigint): number => Number(checked(value));

const checked = (value: bigint): bigint => {
  if (value > MAX_MINOR || value < -MAX_MINOR) {
    throw new MoneyRangeError(`Amount exceeds ${MAX_MINOR_AMOUNT} minor units`);
  }
  return value;
};

export const roundHalfEven = (numerator: bigint, denominator: bigint): bigint => {
  if (denominator === 0n) throw new MoneyRangeError("Division by zero");
  const negative = numerator < 0n !== denominator < 0n;
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  let quotient = n / d;
  const twiceRemainder = (n % d) * 2n;
  if (twiceRemainder > d || (twiceRemainder === d && quotient % 2n === 1n)) quotient += 1n;
  return negative ? -quotient : quotient;
};

export const isValidQuantity = (q: number | string): boolean => quantityThousandths(q) !== null;

export const parseQuantity = (q: number | string): bigint => {
  const thousandths = quantityThousandths(q);
  if (thousandths === null) {
    throw new MoneyRangeError(
      `Quantity must be > 0, at most ${MAX_QUANTITY}, with at most 3 decimals`,
    );
  }
  return thousandths;
};

export const lineAmount = (unitAmount: number, quantity: number | string): number =>
  toMinor(roundHalfEven(toBig(unitAmount) * parseQuantity(quantity), QUANTITY_SCALE));

export const applyRateBps = (amount: number, bps: number): number => {
  if (!Number.isSafeInteger(bps)) throw new MoneyRangeError("Rate must be integer basis points");
  return toMinor(roundHalfEven(toBig(amount) * BigInt(bps), BPS_SCALE));
};

export const sumMinor = (amounts: readonly number[]): number =>
  toMinor(amounts.reduce((total, amount) => total + toBig(amount), 0n));

export const formatMoney = (amount: number, currency: CurrencyCode, locale = "en"): string => {
  const digits = currencyMinorUnits(currency);
  const minor = toBig(amount);
  const negative = minor < 0n;
  const padded = (negative ? -minor : minor).toString().padStart(digits + 1, "0");
  const whole = padded.slice(0, padded.length - digits);
  const decimal = digits === 0 ? whole : `${whole}.${padded.slice(-digits)}`;
  // Intl formats decimal strings exactly (ES2023, untyped under lib es2022); a float could drift.
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format((negative ? `-${decimal}` : decimal) as unknown as number);
};

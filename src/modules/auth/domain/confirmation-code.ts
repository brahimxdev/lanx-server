export const CONFIRMATION_CODE_DIGITS = 6;
export const CONFIRMATION_CODE_TTL_MS = 15 * 60 * 1000;
export const CONFIRMATION_CODE_MAX_ATTEMPTS = 5;
export const CONFIRMATION_CODE_PATTERN = /^\d{6}$/;

export const formatConfirmationCode = (value: number): string =>
  String(value).padStart(CONFIRMATION_CODE_DIGITS, "0");

export const confirmationCodeExpiresAt = (now: Date, linkExpiresAt: Date): Date =>
  new Date(Math.min(now.getTime() + CONFIRMATION_CODE_TTL_MS, linkExpiresAt.getTime()));

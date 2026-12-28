export const PAYMENT_PROVIDERS = ["manual"] as const;
export type PaymentProvider = (typeof PAYMENT_PROVIDERS)[number];

export const PAYMENT_METHODS = [
  "bank_transfer",
  "mobile_money",
  "card",
  "cash",
  "cheque",
  "other",
] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

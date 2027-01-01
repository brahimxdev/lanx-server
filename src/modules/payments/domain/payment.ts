export const PAYMENT_PROVIDERS = ["manual", "bachs"] as const;
export type PaymentProvider = (typeof PAYMENT_PROVIDERS)[number];

export const MANUAL_PAYMENT_METHODS = [
  "bank_transfer",
  "mobile_money",
  "card",
  "cash",
  "cheque",
  "other",
] as const;

export const PAYMENT_METHODS = [...MANUAL_PAYMENT_METHODS, "crypto"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_ENTITY_TYPES = ["individual", "company"] as const;
export type PaymentEntityType = (typeof PAYMENT_ENTITY_TYPES)[number];

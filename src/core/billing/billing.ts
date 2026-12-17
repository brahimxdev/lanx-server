




export const BILLING_TYPES = ["fixed", "milestone"] as const;
export type BillingType = (typeof BILLING_TYPES)[number];

export const INVOICE_TRIGGERS = ["on_completion", "on_due_date"] as const;
export type InvoiceTrigger = (typeof INVOICE_TRIGGERS)[number];

export const CHECKOUT_STATUSES = [
  "creating",
  "open",
  "completed",
  "expired",
  "cancelled",
  "failed",
] as const;
export type CheckoutStatus = (typeof CHECKOUT_STATUSES)[number];

export type CheckoutAction = "opened" | "refused" | "complete" | "expire" | "cancel";

const TRANSITIONS: Readonly<
  Record<CheckoutAction, { from: readonly CheckoutStatus[]; to: CheckoutStatus }>
> = {
  opened: { from: ["creating"], to: "open" },
  refused: { from: ["creating"], to: "failed" },
  // A late bank transfer can complete a checkout that has already expired.
  complete: { from: ["open", "expired"], to: "completed" },
  expire: { from: ["open"], to: "expired" },
  cancel: { from: ["open"], to: "cancelled" },
};

export const allowedFrom = (action: CheckoutAction): readonly CheckoutStatus[] =>
  TRANSITIONS[action].from;

export const targetOf = (action: CheckoutAction): CheckoutStatus => TRANSITIONS[action].to;

export const canTransition = (from: CheckoutStatus, action: CheckoutAction): boolean =>
  TRANSITIONS[action].from.includes(from);

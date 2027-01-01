import type { CheckoutStatus } from "./checkout-status.js";

export const MIN_TIME_LEFT_MS = 5 * 60_000;
// Longer than the two 10 s calls a request can make, so a takeover never races one still running.
export const CREATING_WINDOW_MS = 60_000;

export interface PreviousCheckout {
  readonly status: CheckoutStatus;
  readonly amount: number;
  readonly expiresAt: Date | null;
  /** While `creating`: when a request last claimed it. */
  readonly updatedAt: Date;
}

export type CheckoutStep = "reuse" | "in_progress" | "take_over" | "create";

export const nextCheckoutStep = (
  previous: PreviousCheckout | null,
  amountDue: number,
  now: Date,
): CheckoutStep => {
  if (previous?.amount !== amountDue) return "create";
  if (previous.status === "open") {
    const timeLeft = (previous.expiresAt?.getTime() ?? 0) - now.getTime();
    return timeLeft >= MIN_TIME_LEFT_MS ? "reuse" : "create";
  }
  if (previous.status === "creating") {
    const age = now.getTime() - previous.updatedAt.getTime();
    return age < CREATING_WINDOW_MS ? "in_progress" : "take_over";
  }
  return "create";
};

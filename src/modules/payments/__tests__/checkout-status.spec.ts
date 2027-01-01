import { describe, expect, it } from "vitest";
import {
  allowedFrom,
  canTransition,
  CHECKOUT_STATUSES,
  type CheckoutAction,
  type CheckoutStatus,
  targetOf,
} from "../domain/checkout-status.js";

const ACTIONS: readonly CheckoutAction[] = ["opened", "refused", "complete", "expire", "cancel"];

const ALLOWED: ReadonlyArray<[CheckoutStatus, CheckoutAction, CheckoutStatus]> = [
  ["creating", "opened", "open"],
  ["creating", "refused", "failed"],
  ["open", "complete", "completed"],
  ["expired", "complete", "completed"],
  ["open", "expire", "expired"],
  ["open", "cancel", "cancelled"],
];

const DISALLOWED = CHECKOUT_STATUSES.flatMap((from) =>
  ACTIONS.filter((action) => !ALLOWED.some(([f, a]) => f === from && a === action)).map(
    (action) => [from, action] as const,
  ),
);

describe("checkout status", () => {
  it.each(ALLOWED)("%s --%s--> %s", (from, action, to) => {
    expect(canTransition(from, action)).toBe(true);
    expect(allowedFrom(action)).toContain(from);
    expect(targetOf(action)).toBe(to);
  });

  it.each(DISALLOWED)("rejects %s --%s-->", (from, action) => {
    expect(canTransition(from, action)).toBe(false);
    expect(allowedFrom(action)).not.toContain(from);
  });
});

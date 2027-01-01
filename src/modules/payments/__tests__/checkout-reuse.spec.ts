import { describe, expect, it } from "vitest";
import {
  type CheckoutStep,
  CREATING_WINDOW_MS,
  MIN_TIME_LEFT_MS,
  nextCheckoutStep,
  type PreviousCheckout,
} from "../domain/checkout-reuse.js";

const NOW = new Date("2027-01-04T10:00:00.000Z");
const at = (ms: number) => new Date(NOW.getTime() + ms);
const previous = (overrides: Partial<PreviousCheckout> = {}): PreviousCheckout => ({
  status: "open",
  amount: 50_000,
  expiresAt: at(MIN_TIME_LEFT_MS),
  updatedAt: NOW,
  ...overrides,
});

describe("nextCheckoutStep", () => {
  it.each<[string, PreviousCheckout | null, CheckoutStep]>([
    ["no checkout yet", null, "create"],
    ["open with exactly the minimum time left", previous(), "reuse"],
    ["open with less time left", previous({ expiresAt: at(MIN_TIME_LEFT_MS - 1) }), "create"],
    ["open without an expiry", previous({ expiresAt: null }), "create"],
    ["open for another amount", previous({ amount: 40_000 }), "create"],
    [
      "creating, just inside the window",
      previous({ status: "creating", updatedAt: at(1 - CREATING_WINDOW_MS) }),
      "in_progress",
    ],
    [
      "creating, at the end of the window",
      previous({ status: "creating", updatedAt: at(-CREATING_WINDOW_MS) }),
      "take_over",
    ],
    ["creating for another amount", previous({ status: "creating", amount: 40_000 }), "create"],
    ["completed", previous({ status: "completed" }), "create"],
    ["expired", previous({ status: "expired" }), "create"],
    ["cancelled", previous({ status: "cancelled" }), "create"],
    ["failed", previous({ status: "failed" }), "create"],
  ])("%s", (_, checkout, step) => {
    expect(nextCheckoutStep(checkout, 50_000, NOW)).toBe(step);
  });
});

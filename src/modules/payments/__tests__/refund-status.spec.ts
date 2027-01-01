import { describe, expect, it } from "vitest";
import {
  canTransition,
  isFinal,
  REFUND_STATUSES,
  type RefundStatus,
} from "../domain/refund-status.js";

const ALLOWED: ReadonlyArray<[RefundStatus, RefundStatus]> = [
  ["processing", "succeeded"],
  ["processing", "failed"],
];

const DISALLOWED = REFUND_STATUSES.flatMap((from) =>
  REFUND_STATUSES.filter((to) => !ALLOWED.some(([f, t]) => f === from && t === to)).map(
    (to) => [from, to] as const,
  ),
);

describe("refund status", () => {
  it.each(ALLOWED)("%s --> %s", (from, to) => {
    expect(canTransition(from, to)).toBe(true);
  });

  it.each(DISALLOWED)("rejects %s --> %s", (from, to) => {
    expect(canTransition(from, to)).toBe(false);
  });

  it("is final once it succeeded or failed", () => {
    expect(REFUND_STATUSES.filter(isFinal)).toEqual(["succeeded", "failed"]);
  });
});

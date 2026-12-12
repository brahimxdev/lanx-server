import { describe, expect, it } from "vitest";
import { cutoffBefore, isRepeatedlyReconciled } from "../domain/maintenance.js";

const now = new Date("2026-12-08T10:00:00.000Z");
const HOUR_MS = 60 * 60_000;

describe("cutoffBefore", () => {
  it("is the instant `ms` before now", () => {
    expect(cutoffBefore(now, HOUR_MS)).toEqual(new Date("2026-12-08T09:00:00.000Z"));
  });
});

describe("isRepeatedlyReconciled", () => {
  it("is true once the upload completed more than an hour ago", () => {
    expect(isRepeatedlyReconciled(new Date(now.getTime() - HOUR_MS - 1), now)).toBe(true);
  });

  it("is false at exactly an hour, or less", () => {
    expect(isRepeatedlyReconciled(new Date(now.getTime() - HOUR_MS), now)).toBe(false);
    expect(isRepeatedlyReconciled(new Date(now.getTime() - 60_000), now)).toBe(false);
  });

  it("is false for a file never completed by a client (a system file)", () => {
    expect(isRepeatedlyReconciled(null, now)).toBe(false);
  });
});

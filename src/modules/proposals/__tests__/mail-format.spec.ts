import { describe, expect, it } from "vitest";
import { formatDateOn, formatInstantIn, fromNameFor } from "../domain/mail-format.js";

describe("formatDateOn", () => {
  it("formats a date-only value without shifting the day", () => {
    expect(formatDateOn("2027-01-31")).toBe("31 January 2027");
  });
});

describe("formatInstantIn", () => {
  it("formats the instant in the given time zone", () => {
    const at = new Date("2026-12-15T23:30:00.000Z");

    expect(formatInstantIn(at, "Asia/Tokyo")).toBe("16 December 2026 at 08:30 (Asia/Tokyo)");
    expect(formatInstantIn(at, "UTC")).toBe("15 December 2026 at 23:30 (UTC)");
  });
});

describe("fromNameFor", () => {
  it("appends via Lanx", () => {
    expect(fromNameFor("Acme Studio")).toBe("Acme Studio via Lanx");
  });

  it("truncates to 100 characters", () => {
    expect(fromNameFor("a".repeat(120))).toHaveLength(100);
  });
});

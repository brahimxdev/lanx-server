import { describe, expect, it } from "vitest";
import {
  CONFIRMATION_CODE_PATTERN,
  CONFIRMATION_CODE_TTL_MS,
  confirmationCodeExpiresAt,
  formatConfirmationCode,
} from "../domain/confirmation-code.js";

describe("confirmation code", () => {
  it.each([
    [0, "000000"],
    [42, "000042"],
    [999_999, "999999"],
  ])("formats %i as six digits", (value, code) => {
    expect(formatConfirmationCode(value)).toBe(code);
    expect(code).toMatch(CONFIRMATION_CODE_PATTERN);
  });

  it("expires 15 minutes after it is sent", () => {
    const now = new Date("2026-12-17T10:00:00Z");
    const link = new Date("2026-12-18T10:00:00Z");
    expect(confirmationCodeExpiresAt(now, link)).toEqual(
      new Date(now.getTime() + CONFIRMATION_CODE_TTL_MS),
    );
  });

  it("never outlives its link", () => {
    const now = new Date("2026-12-17T10:00:00Z");
    const link = new Date("2026-12-17T10:05:00Z");
    expect(confirmationCodeExpiresAt(now, link)).toEqual(link);
  });
});

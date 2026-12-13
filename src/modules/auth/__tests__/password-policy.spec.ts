import { describe, expect, it } from "vitest";
import {
  isAcceptablePassword,
  isCheckablePassword,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  passwordLength,
} from "../domain/password-policy.js";

describe("password policy (TRD §5.3)", () => {
  it("is 10 to 128 characters", () => {
    expect([PASSWORD_MIN_LENGTH, PASSWORD_MAX_LENGTH]).toEqual([10, 128]);
  });

  it.each([
    [9, false],
    [10, true],
    [128, true],
    [129, false],
  ])("a new password of %i characters is acceptable: %s", (length, expected) => {
    expect(isAcceptablePassword("p".repeat(length))).toBe(expected);
  });

  it("has no composition rules", () => {
    expect(isAcceptablePassword("aaaaaaaaaa")).toBe(true);
    expect(isAcceptablePassword("          ")).toBe(true);
  });

  it("counts an emoji as one character, not as its two UTF-16 units", () => {
    const emoji = "🔑";
    expect(emoji.length).toBe(2);
    expect(passwordLength(emoji)).toBe(1);

    expect(isAcceptablePassword(emoji.repeat(9))).toBe(false);
    expect(isAcceptablePassword(emoji.repeat(10))).toBe(true);
    expect(isAcceptablePassword(emoji.repeat(128))).toBe(true);
    expect(isAcceptablePassword(emoji.repeat(129))).toBe(false);
  });

  it("counts a combining mark as its own code point", () => {
    const decomposed = "é"; // é as e + combining acute
    expect(passwordLength(decomposed)).toBe(2);
    expect(passwordLength("é")).toBe(1);
    expect(isAcceptablePassword(decomposed.repeat(5))).toBe(true);
  });

  it("lets sign-in check any non-empty password up to the cap", () => {
    expect(isCheckablePassword("")).toBe(false);
    expect(isCheckablePassword("short")).toBe(true);
    expect(isCheckablePassword("🔑".repeat(128))).toBe(true);
    expect(isCheckablePassword("p".repeat(129))).toBe(false);
  });
});

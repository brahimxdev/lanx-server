import { describe, expect, it } from "vitest";
import {
  cleanOriginalName,
  FALLBACK_FILE_NAME,
  MAX_ORIGINAL_NAME_LENGTH,
} from "../domain/file-names.js";

describe("cleanOriginalName", () => {
  it("keeps an ordinary name", () => {
    expect(cleanOriginalName("fuel receipt.pdf")).toBe("fuel receipt.pdf");
  });

  it.each([
    ["../../etc/passwd", "passwd"],
    ["C:\\Users\\me\\Desktop\\logo.png", "logo.png"],
    ["/var/tmp/avatar.jpg", "avatar.jpg"],
    ["folder/", FALLBACK_FILE_NAME],
  ])("keeps only the last path segment of %j", (input, expected) => {
    expect(cleanOriginalName(input)).toBe(expected);
  });

  it.each([
    ["\u0000x.pdf", "x.pdf"],
    ["in\u0007voice\u001f.pdf", "invoice.pdf"],
    ["line\r\nbreak.png", "linebreak.png"],
    ["del\u007fete.pdf", "delete.pdf"],
    ["c1\u0085control.pdf", "c1control.pdf"],
  ])("drops control characters from %j", (input, expected) => {
    expect(cleanOriginalName(input)).toBe(expected);
  });

  it.each([
    [".htaccess", "htaccess"],
    ["...hidden.pdf", "hidden.pdf"],
    [" . env", "env"],
  ])("drops leading dots from %j", (input, expected) => {
    expect(cleanOriginalName(input)).toBe(expected);
  });

  it("trims surrounding whitespace", () => {
    expect(cleanOriginalName("   receipt.pdf  ")).toBe("receipt.pdf");
  });

  it("caps a 300-character name at 255 characters", () => {
    const result = cleanOriginalName(`${"a".repeat(296)}.pdf`);
    expect(result).toHaveLength(MAX_ORIGINAL_NAME_LENGTH);
    expect(result).toBe("a".repeat(255));
  });

  it("caps by code point, never splitting a character", () => {
    const result = cleanOriginalName("😀".repeat(300));
    expect(Array.from(result)).toHaveLength(MAX_ORIGINAL_NAME_LENGTH);
    expect(result).toBe("😀".repeat(255));
  });

  it.each(["", "   ", "\u0000\u0001", "...", "../", "\\"])(
    "falls back to %j → 'file' when nothing is left",
    (input) => {
      expect(cleanOriginalName(input)).toBe(FALLBACK_FILE_NAME);
    },
  );

  it("keeps unicode", () => {
    expect(cleanOriginalName("Façture été 2026 — 東京.pdf")).toBe("Façture été 2026 — 東京.pdf");
  });
});

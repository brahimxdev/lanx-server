import { describe, expect, it } from "vitest";
import { isUploadCompleted } from "../domain/file-status.js";
import {
  isUploadWindowClosed,
  matchesDeclaredUpload,
  UPLOAD_GRACE_MS,
} from "../domain/upload-completion.js";

describe("isUploadWindowClosed", () => {
  const expiresAt = new Date("2026-12-08T10:15:00.000Z");
  const at = (offsetMs: number) => new Date(expiresAt.getTime() + offsetMs);

  it("stays open until the grace period after the URL expires has passed", () => {
    expect(isUploadWindowClosed(expiresAt, at(-1))).toBe(false);
    expect(isUploadWindowClosed(expiresAt, at(UPLOAD_GRACE_MS))).toBe(false);
    expect(isUploadWindowClosed(expiresAt, at(UPLOAD_GRACE_MS + 1))).toBe(true);
  });

  it("never closes for a row without an upload expiry", () => {
    expect(isUploadWindowClosed(null, at(365 * UPLOAD_GRACE_MS))).toBe(false);
  });
});

describe("matchesDeclaredUpload", () => {
  const declared = { declaredSizeBytes: 482_113, declaredContentType: "application/pdf" };

  it("matches the declared size and type", () => {
    expect(matchesDeclaredUpload(declared, { size: 482_113, contentType: "application/pdf" })).toBe(
      true,
    );
  });

  it("ignores case and parameters in the stored content type", () => {
    expect(
      matchesDeclaredUpload(declared, { size: 482_113, contentType: "Application/PDF; x=y" }),
    ).toBe(true);
  });

  it("refuses a different size", () => {
    expect(matchesDeclaredUpload(declared, { size: 482_114, contentType: "application/pdf" })).toBe(
      false,
    );
  });

  it("refuses a different type", () => {
    expect(matchesDeclaredUpload(declared, { size: 482_113, contentType: "image/png" })).toBe(
      false,
    );
  });
});

describe("isUploadCompleted", () => {
  it.each([
    ["processing", true],
    ["ready", true],
    ["pending", false],
    ["rejected", false],
    ["expired", false],
    ["deleted", false],
  ] as const)("%s → %s", (status, expected) => {
    expect(isUploadCompleted(status)).toBe(expected);
  });
});

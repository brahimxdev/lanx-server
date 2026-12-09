import { describe, expect, it } from "vitest";
import type { FileStatus } from "../domain/file-status.js";
import { quotaBytes } from "../domain/quota.js";

const file = (status: FileStatus, sizeBytes: number | null = null) => ({
  status,
  declaredSizeBytes: 1_000,
  sizeBytes,
});

describe("quotaBytes", () => {
  it.each(["pending", "processing"] as const)("counts the declared size while %s", (status) => {
    expect(quotaBytes(file(status))).toBe(1_000);
  });

  it("counts the final stored size once ready", () => {
    expect(quotaBytes(file("ready", 380))).toBe(380);
  });

  it("falls back to the declared size if a ready row has no final size", () => {
    expect(quotaBytes(file("ready", null))).toBe(1_000);
  });

  it.each(["rejected", "expired", "deleted"] as const)("counts nothing once %s", (status) => {
    expect(quotaBytes(file(status, 380))).toBe(0);
  });
});

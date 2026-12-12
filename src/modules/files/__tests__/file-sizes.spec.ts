import { describe, expect, it } from "vitest";
import { formatBytes } from "../domain/file-sizes.js";

describe("formatBytes", () => {
  it.each([
    [1, "1 byte"],
    [512, "512 bytes"],
    [1024, "1 KiB"],
    [1536, "1.5 KiB"],
    [5 * 1024 * 1024, "5 MiB"],
    [10 * 1024 * 1024 + 1, "10 MiB"],
    [482_113, "470.8 KiB"],
    [1024 ** 3, "1 GiB"],
  ])("formats %i as %s", (bytes, expected) => {
    expect(formatBytes(bytes)).toBe(expected);
  });
});

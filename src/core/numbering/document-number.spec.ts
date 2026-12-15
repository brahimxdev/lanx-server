import { describe, expect, it } from "vitest";
import { formatDocumentNumber } from "./document-number.js";

describe("formatDocumentNumber", () => {
  it.each([
    [1, "PRO-0001"],
    [7, "PRO-0007"],
    [9999, "PRO-9999"],
    [10000, "PRO-10000"],
  ])("formats proposal %i as %s", (value, expected) => {
    expect(formatDocumentNumber("proposal", value)).toBe(expected);
  });
});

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

  it.each([
    [1, "CON-0001"],
    [3, "CON-0003"],
    [10000, "CON-10000"],
  ])("formats contract %i as %s", (value, expected) => {
    expect(formatDocumentNumber("contract", value)).toBe(expected);
  });

  it.each([
    [1, "INV-0001"],
    [42, "INV-0042"],
    [10000, "INV-10000"],
  ])("formats invoice %i as %s", (value, expected) => {
    expect(formatDocumentNumber("invoice", value)).toBe(expected);
  });
});

import { describe, expect, it } from "vitest";
import { INVOICE_STATUSES } from "../domain/invoice-status.js";
import { isOverdue } from "../domain/overdue.js";

const TODAY = "2027-01-01";

describe("isOverdue", () => {
  it.each([
    ["yesterday", "2026-12-31", true],
    ["today", TODAY, false],
    ["tomorrow", "2027-01-02", false],
    ["never", null, false],
  ])("an open invoice due %s", (_label, dueOn, expected) => {
    expect(isOverdue({ status: "open", dueOn }, TODAY)).toBe(expected);
  });

  it("only applies while open", () => {
    expect(
      INVOICE_STATUSES.filter((status) => isOverdue({ status, dueOn: "2026-12-31" }, TODAY)),
    ).toEqual(["open"]);
  });
});

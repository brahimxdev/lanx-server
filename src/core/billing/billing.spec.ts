import { describe, expect, it } from "vitest";
import { milestoneInput } from "./milestone-input.js";

describe("milestoneInput", () => {
  const valid = { title: "Design", amount: 50000 };

  it("defaults invoiceTrigger to on_completion", () => {
    expect(milestoneInput.parse(valid)).toEqual({ ...valid, invoiceTrigger: "on_completion" });
  });

  it("keeps an explicit trigger, description and dueOn", () => {
    const input = {
      ...valid,
      description: "  Wireframes  ",
      dueOn: "2026-12-31",
      invoiceTrigger: "on_due_date",
    };

    expect(milestoneInput.parse(input)).toEqual({ ...input, description: "Wireframes" });
  });

  it.each([0, -1, 1.5])("rejects amount %s", (amount) => {
    expect(milestoneInput.safeParse({ ...valid, amount }).success).toBe(false);
  });

  it("accepts amount 1", () => {
    expect(milestoneInput.safeParse({ ...valid, amount: 1 }).success).toBe(true);
  });

  it.each(["31/12/2026", "2026-13-01", "2026-12-31T00:00:00Z", "0000-01-01"])(
    "rejects dueOn %s",
    (dueOn) => {
      expect(milestoneInput.safeParse({ ...valid, dueOn }).success).toBe(false);
    },
  );

  it("accepts a null dueOn", () => {
    expect(milestoneInput.safeParse({ ...valid, dueOn: null }).success).toBe(true);
  });

  it.each([
    ["an empty title", { title: "   " }],
    ["an unknown trigger", { invoiceTrigger: "on_signing" }],
    ["an unknown field", { extra: true }],
  ])("rejects %s", (_, overrides) => {
    expect(milestoneInput.safeParse({ ...valid, ...overrides }).success).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import {
  CONTRACT_PROBLEMS,
  problemsOf,
  type SendabilityInput,
} from "../domain/contract-sendability.js";

const valid: SendabilityInput = {
  scope: "Logo and palette.",
  billingType: "milestone",
  totalAmount: 190000,
  milestones: [{ amount: 90000 }, { amount: 100000 }],
};

describe("problemsOf", () => {
  it("returns nothing for a complete milestone schedule", () => {
    expect(problemsOf(valid)).toEqual([]);
  });

  it("returns nothing for a fixed contract with one milestone", () => {
    expect(
      problemsOf({ ...valid, billingType: "fixed", milestones: [{ amount: 190000 }] }),
    ).toEqual([]);
  });

  it.each([
    ["no_scope", { scope: null }],
    ["no_scope", { scope: "  \n " }],
    ["fixed_needs_one_milestone", { billingType: "fixed" as const }],
    ["schedule_mismatch", { totalAmount: 190001 }],
  ])("reports %s alone", (code, overrides) => {
    expect(problemsOf({ ...valid, ...overrides })).toEqual([code]);
  });

  it("reports zero_total and no_milestones on an empty draft", () => {
    expect(
      problemsOf({ ...valid, billingType: "milestone", totalAmount: 0, milestones: [] }),
    ).toEqual(["zero_total", "no_milestones"]);
  });

  it("reports no_milestones with the mismatch it implies", () => {
    expect(problemsOf({ ...valid, milestones: [] })).toEqual([
      "no_milestones",
      "schedule_mismatch",
    ]);
  });

  it("reports every problem in the documented order", () => {
    expect(
      problemsOf({
        scope: "",
        billingType: "fixed",
        totalAmount: 0,
        milestones: [{ amount: 1 }, { amount: 2 }],
      }),
    ).toEqual(["no_scope", "zero_total", "fixed_needs_one_milestone", "schedule_mismatch"]);
    expect(
      problemsOf({ scope: null, billingType: "fixed", totalAmount: 5, milestones: [] }),
    ).toEqual(["no_scope", "no_milestones", "fixed_needs_one_milestone", "schedule_mismatch"]);
  });

  it("orders codes as CONTRACT_PROBLEMS", () => {
    const problems = problemsOf({
      scope: null,
      billingType: "fixed",
      totalAmount: 0,
      milestones: [],
    });
    expect(problems).toEqual(CONTRACT_PROBLEMS.filter((code) => problems.includes(code)));
  });
});

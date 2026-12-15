import { describe, expect, it } from "vitest";
import {
  PROPOSAL_PROBLEMS,
  problemsOf,
  type SendabilityInput,
} from "../domain/proposal-sendability.js";

const TODAY = "2027-03-14";

const sendable = (overrides: Partial<SendabilityInput> = {}): SendabilityInput => ({
  lines: [{}],
  milestones: [{ amount: 190000 }],
  billingType: "fixed",
  discount: 10000,
  subtotal: 200000,
  validUntilOn: "2027-04-01",
  today: TODAY,
  ...overrides,
});

describe("problemsOf", () => {
  it("is empty for a sendable proposal", () => {
    expect(problemsOf(sendable())).toEqual([]);
    expect(
      problemsOf(
        sendable({
          billingType: "milestone",
          milestones: [{ amount: 90000 }, { amount: 100000 }],
          validUntilOn: null,
        }),
      ),
    ).toEqual([]);
  });

  it.each<[string, Partial<SendabilityInput>]>([
    ["no_line_items", { lines: [], subtotal: 0, discount: 0, milestones: [{ amount: 0 }] }],
    ["no_milestones", { billingType: "milestone", milestones: [], discount: 200000 }],
    ["fixed_needs_one_milestone", { milestones: [{ amount: 90000 }, { amount: 100000 }] }],
    ["schedule_mismatch", { milestones: [{ amount: 200000 }] }],
    ["valid_until_past", { validUntilOn: "2027-03-13" }],
  ])("reports %s on its own", (code, overrides) => {
    expect(problemsOf(sendable(overrides))).toEqual([code]);
  });

  it("reports every problem in the TRD order", () => {
    expect(
      problemsOf(
        sendable({
          lines: [],
          milestones: [],
          subtotal: 0,
          discount: 0,
          validUntilOn: "2027-03-13",
        }),
      ),
    ).toEqual(["no_line_items", "no_milestones", "fixed_needs_one_milestone", "valid_until_past"]);

    expect(
      problemsOf(
        sendable({
          lines: [],
          milestones: [],
          subtotal: 5000,
          discount: 0,
          validUntilOn: "2026-01-01",
        }),
      ),
    ).toEqual(PROPOSAL_PROBLEMS);
  });

  it("accepts validUntilOn on today and refuses the day before", () => {
    expect(problemsOf(sendable({ validUntilOn: TODAY }))).toEqual([]);
    expect(problemsOf(sendable({ validUntilOn: "2027-03-13" }))).toEqual(["valid_until_past"]);
  });

  it("compares dates across month and year boundaries", () => {
    expect(problemsOf(sendable({ validUntilOn: "2026-12-31", today: "2027-01-01" }))).toEqual([
      "valid_until_past",
    ]);
    expect(problemsOf(sendable({ validUntilOn: "2027-02-01", today: "2027-01-31" }))).toEqual([]);
  });

  it("only asks milestone billing for a matching sum, not one milestone", () => {
    expect(
      problemsOf(sendable({ billingType: "milestone", milestones: [{ amount: 190000 }] })),
    ).toEqual([]);
  });
});

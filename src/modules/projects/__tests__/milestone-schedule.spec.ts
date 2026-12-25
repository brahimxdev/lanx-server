import { describe, expect, it } from "vitest";
import { MAX_MINOR_AMOUNT, MoneyRangeError } from "@/core/money/index.js";
import { problemsOf, type ScheduleInput, toMilestoneItems } from "../domain/milestone-schedule.js";

const schedule = (overrides: Partial<ScheduleInput> = {}): ScheduleInput => ({
  billingType: "milestone",
  totalAmount: 300,
  milestones: [{ amount: 100 }, { amount: 200 }],
  ...overrides,
});

describe("problemsOf", () => {
  it("accepts schedules that add up", () => {
    expect(problemsOf(schedule())).toEqual([]);
    expect(problemsOf(schedule({ milestones: [{ amount: 300 }] }))).toEqual([]);
    expect(problemsOf(schedule({ billingType: "fixed", milestones: [{ amount: 300 }] }))).toEqual(
      [],
    );
  });

  it("reports a zero total", () => {
    expect(problemsOf(schedule({ totalAmount: 0, milestones: [{ amount: 0 }] }))).toEqual([
      "zero_total",
    ]);
  });

  it("reports an empty schedule, which can't add up either", () => {
    expect(problemsOf(schedule({ milestones: [] }))).toEqual([
      "no_milestones",
      "schedule_mismatch",
    ]);
  });

  it("reports a fixed project with two milestones", () => {
    expect(problemsOf(schedule({ billingType: "fixed" }))).toEqual(["fixed_needs_one_milestone"]);
  });

  it.each([299, 301])("reports a total of %s that is off by one", (totalAmount) => {
    expect(problemsOf(schedule({ totalAmount }))).toEqual(["schedule_mismatch"]);
  });

  it("lists problems together in a stable order", () => {
    expect(problemsOf(schedule({ billingType: "fixed", totalAmount: 0, milestones: [] }))).toEqual([
      "zero_total",
      "no_milestones",
      "fixed_needs_one_milestone",
    ]);
    expect(problemsOf(schedule({ billingType: "fixed", totalAmount: 0 }))).toEqual([
      "zero_total",
      "fixed_needs_one_milestone",
      "schedule_mismatch",
    ]);
    expect(problemsOf(schedule({ billingType: "fixed", milestones: [] }))).toEqual([
      "no_milestones",
      "fixed_needs_one_milestone",
      "schedule_mismatch",
    ]);
  });

  it("stays exact at MAX_MINOR_AMOUNT", () => {
    const milestones = [{ amount: MAX_MINOR_AMOUNT - 1 }, { amount: 1 }];
    expect(problemsOf(schedule({ totalAmount: MAX_MINOR_AMOUNT, milestones }))).toEqual([]);
    expect(problemsOf(schedule({ totalAmount: MAX_MINOR_AMOUNT - 1, milestones }))).toEqual([
      "schedule_mismatch",
    ]);
  });

  it("throws when the schedule adds up to more than MAX_MINOR_AMOUNT", () => {
    const milestones = [{ amount: MAX_MINOR_AMOUNT }, { amount: 1 }];
    expect(() => problemsOf(schedule({ totalAmount: MAX_MINOR_AMOUNT, milestones }))).toThrow(
      MoneyRangeError,
    );
  });
});

describe("toMilestoneItems", () => {
  it("numbers positions in array order and stores blank or missing fields as null", () => {
    expect(
      toMilestoneItems([
        { title: "Deposit", description: "", amount: 1, invoiceTrigger: "on_completion" },
        {
          title: "Delivery",
          description: "Final files",
          amount: 2,
          dueOn: "2027-01-05",
          invoiceTrigger: "on_due_date",
        },
      ]),
    ).toEqual([
      {
        position: 0,
        title: "Deposit",
        description: null,
        amount: 1,
        dueOn: null,
        invoiceTrigger: "on_completion",
      },
      {
        position: 1,
        title: "Delivery",
        description: "Final files",
        amount: 2,
        dueOn: "2027-01-05",
        invoiceTrigger: "on_due_date",
      },
    ]);
  });
});

import type { BillingType } from "@/core/billing/index.js";
import { sumMinor } from "@/core/money/index.js";

export const PROJECT_SCHEDULE_PROBLEMS = [
  "zero_total",
  "no_milestones",
  "fixed_needs_one_milestone",
  "schedule_mismatch",
] as const;
export type ProjectScheduleProblem = (typeof PROJECT_SCHEDULE_PROBLEMS)[number];

export interface ScheduleInput {
  billingType: BillingType;
  totalAmount: number;
  milestones: readonly { amount: number }[];
}

export const problemsOf = ({
  billingType,
  totalAmount,
  milestones,
}: ScheduleInput): ProjectScheduleProblem[] => {
  const problems: ProjectScheduleProblem[] = [];
  if (totalAmount === 0) problems.push("zero_total");
  if (milestones.length === 0) problems.push("no_milestones");
  if (billingType === "fixed" && milestones.length !== 1) {
    problems.push("fixed_needs_one_milestone");
  }
  if (sumMinor(milestones.map((m) => m.amount)) !== totalAmount) {
    problems.push("schedule_mismatch");
  }
  return problems;
};

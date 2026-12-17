import type { BillingType } from "@/core/billing/index.js";
import { sumMinor } from "@/core/money/index.js";

export const CONTRACT_PROBLEMS = [
  "no_scope",
  "zero_total",
  "no_milestones",
  "fixed_needs_one_milestone",
  "schedule_mismatch",
] as const;
export type ContractProblem = (typeof CONTRACT_PROBLEMS)[number];

export interface SendabilityInput {
  scope: string | null;
  billingType: BillingType;
  totalAmount: number;
  milestones: readonly { amount: number }[];
}

export const problemsOf = ({
  scope,
  billingType,
  totalAmount,
  milestones,
}: SendabilityInput): ContractProblem[] => {
  const problems: ContractProblem[] = [];
  if (scope === null || scope.trim() === "") problems.push("no_scope");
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

import { sumMinor } from "@/core/money/index.js";
import type { BillingType } from "@/core/billing/index.js";

export const PROPOSAL_PROBLEMS = [
  "no_line_items",
  "no_milestones",
  "fixed_needs_one_milestone",
  "schedule_mismatch",
  "valid_until_past",
] as const;
export type ProposalProblem = (typeof PROPOSAL_PROBLEMS)[number];

export interface SendabilityInput {
  lines: readonly unknown[];
  milestones: readonly { amount: number }[];
  billingType: BillingType;
  discount: number;
  subtotal: number;
  validUntilOn: string | null;
  today: string;
}

export const problemsOf = ({
  lines,
  milestones,
  billingType,
  discount,
  subtotal,
  validUntilOn,
  today,
}: SendabilityInput): ProposalProblem[] => {
  const problems: ProposalProblem[] = [];
  if (lines.length === 0) problems.push("no_line_items");
  if (milestones.length === 0) problems.push("no_milestones");
  if (billingType === "fixed" && milestones.length !== 1) {
    problems.push("fixed_needs_one_milestone");
  }
  if (sumMinor(milestones.map((m) => m.amount)) !== subtotal - discount) {
    problems.push("schedule_mismatch");
  }
  // YYYY-MM-DD strings compare in calendar order.
  if (validUntilOn !== null && validUntilOn < today) problems.push("valid_until_past");
  return problems;
};

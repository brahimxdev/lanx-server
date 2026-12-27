export const INVOICE_PROBLEMS = ["no_line_items", "zero_total", "due_on_past"] as const;
export type InvoiceProblem = (typeof INVOICE_PROBLEMS)[number];

export interface SendabilityInput {
  lines: readonly unknown[];
  total: number;
  dueOn: string | null;
  today: string;
}

export const problemsOf = ({ lines, total, dueOn, today }: SendabilityInput): InvoiceProblem[] => {
  const problems: InvoiceProblem[] = [];
  if (lines.length === 0) problems.push("no_line_items");
  if (total === 0) problems.push("zero_total");
  // YYYY-MM-DD strings compare in calendar order.
  if (dueOn !== null && dueOn < today) problems.push("due_on_past");
  return problems;
};

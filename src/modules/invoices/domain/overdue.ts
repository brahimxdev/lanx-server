import type { InvoiceStatus } from "./invoice-status.js";

export interface OverdueState {
  status: InvoiceStatus;
  dueOn: string | null;
}

// YYYY-MM-DD strings compare in calendar order.
export const isOverdue = ({ status, dueOn }: OverdueState, today: string): boolean =>
  status === "open" && dueOn !== null && dueOn < today;

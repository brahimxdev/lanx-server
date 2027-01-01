import { sumMinor } from "@/core/money/index.js";
import { assertTransition, type InvoiceStatus } from "./invoice-status.js";

export interface BalanceInput {
  status: InvoiceStatus;
  total: number;
  received: number;
  paidAt: Date | null;
}

export interface InvoiceBalance {
  status: InvoiceStatus;
  amountPaid: number;
  amountDue: number;
  paidAt: Date | null;
}

export const balanceFor = ({ status, total, received, paidAt }: BalanceInput): InvoiceBalance => {
  if (status === "void") return { status, amountPaid: 0, amountDue: total, paidAt: null };
  assertTransition(status, "settle");

  if (received >= total) {
    if (paidAt === null) throw new Error("A covered invoice needs the date it was paid");
    return { status: "paid", amountPaid: total, amountDue: 0, paidAt };
  }
  return {
    status: "open",
    amountPaid: received,
    amountDue: sumMinor([total, -received]),
    paidAt: null,
  };
};

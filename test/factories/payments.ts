import type { DbExecutor } from "@/core/database/database.types.js";
import type { InvoiceRow } from "@/modules/invoices/invoices.tables.js";
import type { NewPayment } from "@/modules/payments/payments.repository.js";
import {
  type NewPaymentRow,
  type PaymentRow,
  payments,
} from "@/modules/payments/payments.tables.js";

type PaidInvoice = Pick<InvoiceRow, "id" | "ownerId" | "currency">;

export const buildPayment = (
  invoice: PaidInvoice,
  overrides: Partial<NewPaymentRow> = {},
): NewPayment => ({
  provider: "manual",
  method: "bank_transfer",
  amount: 50000,
  currency: invoice.currency,
  paidAt: new Date("2026-12-30T12:00:00.000Z"),
  reference: "TRF-8841",
  note: null,
  ...overrides,
  ownerId: invoice.ownerId,
  invoiceId: invoice.id,
});

// Inserts the row only: the caller sets the invoice's amountPaid and amountDue to match.
export const insertPayment = async (
  db: DbExecutor,
  invoice: PaidInvoice,
  overrides: Partial<NewPaymentRow> = {},
): Promise<PaymentRow> => {
  const [payment] = await db.insert(payments).values(buildPayment(invoice, overrides)).returning();
  if (!payment) throw new Error("insertPayment returned no row");
  return payment;
};

import type { InvoiceProblem } from "./domain/invoice-sendability.js";
import { isOverdue } from "./domain/overdue.js";
import type { InvoiceDraftPatch } from "./invoices.repository.js";
import type { InvoiceResponse, UpdateInvoiceRequest } from "./invoices.schemas.js";
import type { InvoiceLineItemRow, InvoiceRow } from "./invoices.tables.js";

export interface InvoiceDetail {
  invoice: InvoiceRow;
  lines: InvoiceLineItemRow[];
  milestoneId: string | null;
  problems: InvoiceProblem[];
  today: string;
}

export const toInvoiceResponse = ({
  invoice,
  lines,
  milestoneId,
  problems,
  today,
}: InvoiceDetail): InvoiceResponse => ({
  id: invoice.id,
  number: invoice.number,
  status: invoice.status,
  overdue: isOverdue(invoice, today),
  clientId: invoice.clientId,
  projectId: invoice.projectId,
  milestoneId,
  currency: invoice.currency,
  lineItems: [...lines]
    .sort((a, b) => a.position - b.position)
    .map((line) => ({
      id: line.id,
      kind: line.kind,
      description: line.description,
      quantity: Number(line.quantity),
      unitAmount: line.unitAmount,
      amount: line.amount,
    })),
  subtotal: invoice.subtotal,
  discount: invoice.discount,
  taxRateBps: invoice.taxRateBps,
  tax: invoice.tax,
  total: invoice.total,
  amountPaid: invoice.amountPaid,
  amountDue: invoice.amountDue,
  dueOn: invoice.dueOn,
  notes: invoice.notes,
  problems,
  publicUrl: null,
  pdfFileId: invoice.pdfFileId,
  sentAt: invoice.sentAt?.toISOString() ?? null,
  viewedAt: invoice.viewedAt?.toISOString() ?? null,
  paidAt: invoice.paidAt?.toISOString() ?? null,
  voidedAt: invoice.voidedAt?.toISOString() ?? null,
  voidReason: invoice.voidReason,
  createdAt: invoice.createdAt.toISOString(),
  updatedAt: invoice.updatedAt.toISOString(),
});

export const toDraftPatch = (body: UpdateInvoiceRequest): InvoiceDraftPatch => {
  const { lineItems: _lines, ...fields } = body;
  return Object.fromEntries(
    Object.entries(fields)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, value === "" ? null : value]),
  ) as InvoiceDraftPatch;
};

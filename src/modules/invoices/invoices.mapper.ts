import type { ActivityEventRow } from "@/core/activity/index.js";
import type { Page } from "@/core/http/index.js";
import type { DownloadUrlResponse } from "@/modules/files/files.schemas.js";
import type { SignedDownload } from "@/modules/files/files.service.js";
import type { SenderProfile } from "@/modules/users/users.service.js";
import type { InvoiceProblem } from "./domain/invoice-sendability.js";
import { isOverdue } from "./domain/overdue.js";
import type { InvoiceDraftPatch } from "./invoices.repository.js";
import type {
  ActivityListResponse,
  InvoiceListItem,
  InvoiceResponse,
  ListInvoicesResponse,
  PublicInvoiceResponse,
  SenderSnapshot,
  UpdateInvoiceRequest,
} from "./invoices.schemas.js";
import type { InvoiceLineItemRow, InvoiceRow } from "./invoices.tables.js";

export interface InvoiceDetail {
  invoice: InvoiceRow;
  lines: InvoiceLineItemRow[];
  milestoneId: string | null;
  problems: InvoiceProblem[];
  publicUrl: string | null;
  today: string;
}

const byPosition = (lines: readonly InvoiceLineItemRow[]): InvoiceLineItemRow[] =>
  [...lines].sort((a, b) => a.position - b.position);

export const toInvoiceResponse = ({
  invoice,
  lines,
  milestoneId,
  problems,
  publicUrl,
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
  lineItems: byPosition(lines).map((line) => ({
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
  publicUrl,
  pdfFileId: invoice.pdfFileId,
  sentAt: invoice.sentAt?.toISOString() ?? null,
  viewedAt: invoice.viewedAt?.toISOString() ?? null,
  paidAt: invoice.paidAt?.toISOString() ?? null,
  voidedAt: invoice.voidedAt?.toISOString() ?? null,
  voidReason: invoice.voidReason,
  createdAt: invoice.createdAt.toISOString(),
  updatedAt: invoice.updatedAt.toISOString(),
});

export interface PublicInvoice {
  invoice: InvoiceRow;
  lines: InvoiceLineItemRow[];
  today: string;
}

export const toPublicInvoice = ({
  invoice,
  lines,
  today,
}: PublicInvoice): PublicInvoiceResponse => {
  const { clientSnapshot, senderSnapshot } = invoice;
  if (!clientSnapshot || !senderSnapshot) {
    throw new Error(`Invoice ${invoice.id} has no snapshots`);
  }
  return {
    number: invoice.number,
    status: invoice.status,
    overdue: isOverdue(invoice, today),
    currency: invoice.currency,
    lineItems: byPosition(lines).map((line) => ({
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
    sentAt: invoice.sentAt?.toISOString() ?? null,
    paidAt: invoice.paidAt?.toISOString() ?? null,
    pdfReady: invoice.pdfFileId !== null,
    from: {
      businessName: senderSnapshot.businessName,
      legalName: senderSnapshot.legalName,
      email: senderSnapshot.email,
      taxId: senderSnapshot.taxId,
      address: senderSnapshot.address,
      logoUrl: senderSnapshot.logoUrl,
    },
    to: {
      displayName: clientSnapshot.displayName,
      email: clientSnapshot.email,
      address: clientSnapshot.address,
      taxId: clientSnapshot.taxId,
    },
  };
};

export const toDownloadUrlResponse = ({ url, expiresAt }: SignedDownload): DownloadUrlResponse => ({
  url,
  expiresAt: expiresAt.toISOString(),
});

export const toInvoiceSenderSnapshot = (profile: SenderProfile): SenderSnapshot => ({
  businessName: profile.businessName,
  legalName: profile.legalName,
  email: profile.email,
  taxId: profile.taxId,
  address: profile.address,
  logoUrl: profile.logoUrl,
  logoFileId: profile.logoFileId,
});

export type InvoiceListRow = InvoiceRow & { clientName: string; overdue: boolean };

export const toInvoiceListItem = (row: InvoiceListRow): InvoiceListItem => ({
  id: row.id,
  number: row.number,
  status: row.status,
  overdue: row.overdue,
  clientId: row.clientId,
  clientName: row.clientName,
  projectId: row.projectId,
  currency: row.currency,
  total: row.total,
  amountDue: row.amountDue,
  dueOn: row.dueOn,
  sentAt: row.sentAt?.toISOString() ?? null,
  paidAt: row.paidAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

export const toInvoiceListResponse = (page: Page<InvoiceListRow>): ListInvoicesResponse => ({
  data: page.data.map(toInvoiceListItem),
  nextCursor: page.nextCursor,
});

export const toActivityListResponse = (page: Page<ActivityEventRow>): ActivityListResponse => ({
  data: page.data.map((event) => ({
    id: event.id,
    action: event.action,
    actor: event.actor,
    occurredAt: event.occurredAt.toISOString(),
    data: event.data,
  })),
  nextCursor: page.nextCursor,
});

export const toDraftPatch = (body: UpdateInvoiceRequest): InvoiceDraftPatch => {
  const { lineItems: _lines, ...fields } = body;
  return Object.fromEntries(
    Object.entries(fields)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, value === "" ? null : value]),
  ) as InvoiceDraftPatch;
};

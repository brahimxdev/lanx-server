import type { InvoiceStatus } from "./invoice-status.js";

export interface InvoiceLinkState {
  status: InvoiceStatus;
  publicTokenRevokedAt: Date | null;
}

export const isInvoiceLinkActive = ({ status, publicTokenRevokedAt }: InvoiceLinkState): boolean =>
  publicTokenRevokedAt === null && (status === "open" || status === "paid");

import { describe, expect, it } from "vitest";
import {
  type InvoiceListRow,
  toInvoiceListItem,
  toInvoiceListResponse,
} from "../invoices.mapper.js";

const row: InvoiceListRow = {
  id: "0193a000-0000-7000-8000-000000000001",
  ownerId: "0193a000-0000-7000-8000-000000000002",
  clientId: "0193a000-0000-7000-8000-000000000003",
  projectId: null,
  number: "INV-0007",
  status: "paid",
  currency: "USD",
  discount: 0,
  taxRateBps: 0,
  subtotal: 5000,
  tax: 0,
  total: 5000,
  amountPaid: 5000,
  amountDue: 0,
  dueOn: "2027-01-14",
  notes: "Private until sent",
  clientSnapshot: null,
  senderSnapshot: null,
  publicTokenHash: "hash",
  publicTokenCiphertext: "ciphertext",
  publicTokenRevokedAt: null,
  pdfFileId: null,
  sentAt: new Date("2027-01-01T09:00:00.000Z"),
  viewedAt: null,
  paidAt: new Date("2027-01-02T09:00:00.000Z"),
  voidedAt: null,
  voidReason: null,
  createdAt: new Date("2026-12-31T09:00:00.000Z"),
  updatedAt: new Date("2027-01-02T09:00:00.000Z"),
  clientName: "Acme Ltd",
  overdue: false,
};

describe("toInvoiceListItem", () => {
  it("returns exactly the list fields, without tokens, snapshots or notes", () => {
    expect(toInvoiceListItem(row)).toEqual({
      id: row.id,
      number: "INV-0007",
      status: "paid",
      overdue: false,
      clientId: row.clientId,
      clientName: "Acme Ltd",
      projectId: null,
      currency: "USD",
      total: 5000,
      amountDue: 0,
      dueOn: "2027-01-14",
      sentAt: "2027-01-01T09:00:00.000Z",
      paidAt: "2027-01-02T09:00:00.000Z",
      createdAt: "2026-12-31T09:00:00.000Z",
      updatedAt: "2027-01-02T09:00:00.000Z",
    });
  });

  it("keeps null dates null", () => {
    expect(
      toInvoiceListItem({ ...row, status: "draft", dueOn: null, sentAt: null, paidAt: null }),
    ).toMatchObject({ dueOn: null, sentAt: null, paidAt: null });
  });

  it("keeps the cursor of the page", () => {
    expect(toInvoiceListResponse({ data: [row], nextCursor: "next" })).toEqual({
      data: [toInvoiceListItem(row)],
      nextCursor: "next",
    });
  });
});

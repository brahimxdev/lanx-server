import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  type InvoiceDetail,
  toDraftPatch,
  toInvoiceResponse,
  toPublicInvoice,
} from "../invoices.mapper.js";
import { invoiceResponseSchema, publicInvoiceResponseSchema } from "../invoices.schemas.js";
import type { InvoiceLineItemRow, InvoiceRow } from "../invoices.tables.js";

const createdAt = new Date("2026-12-31T08:55:00.000Z");
const updatedAt = new Date("2027-01-03T10:00:00.000Z");
const sentAt = new Date("2026-12-31T09:00:00.000Z");
const ownerId = randomUUID();
const invoiceId = randomUUID();

const address = {
  line1: null,
  line2: null,
  city: null,
  region: null,
  postalCode: null,
  country: null,
};

const invoiceRow = (overrides: Partial<InvoiceRow> = {}): InvoiceRow => ({
  id: invoiceId,
  ownerId,
  clientId: randomUUID(),
  projectId: null,
  number: "INV-0007",
  status: "draft",
  currency: "USD",
  discount: 0,
  taxRateBps: 750,
  subtotal: 53000,
  tax: 3975,
  total: 56975,
  amountPaid: 0,
  amountDue: 56975,
  dueOn: null,
  notes: null,
  clientSnapshot: null,
  senderSnapshot: null,
  publicTokenHash: null,
  publicTokenCiphertext: null,
  publicTokenRevokedAt: null,
  pdfFileId: null,
  sentAt: null,
  viewedAt: null,
  paidAt: null,
  voidedAt: null,
  voidReason: null,
  createdAt,
  updatedAt,
  ...overrides,
});

const openRow = (overrides: Partial<InvoiceRow> = {}): InvoiceRow =>
  invoiceRow({
    status: "open",
    sentAt,
    dueOn: "2027-01-14",
    clientSnapshot: {
      displayName: "Acme",
      companyName: null,
      firstName: null,
      lastName: null,
      email: "client@example.com",
      phone: null,
      address,
      taxId: null,
    },
    senderSnapshot: {
      businessName: "Studio",
      legalName: null,
      email: "studio@example.com",
      taxId: null,
      address,
      logoUrl: null,
      logoFileId: null,
    },
    publicTokenHash: "a".repeat(64),
    publicTokenCiphertext: "ciphertext",
    ...overrides,
  });

const lineRow = (overrides: Partial<InvoiceLineItemRow> = {}): InvoiceLineItemRow => ({
  id: randomUUID(),
  ownerId,
  invoiceId,
  kind: "custom",
  position: 0,
  description: "Design",
  quantity: "1.000",
  unitAmount: 50000,
  amount: 50000,
  createdAt,
  updatedAt,
  ...overrides,
});

const detail = (overrides: Partial<InvoiceDetail> = {}): InvoiceDetail => ({
  invoice: invoiceRow(),
  lines: [],
  milestoneId: null,
  problems: [],
  publicUrl: null,
  today: "2027-01-10",
  ...overrides,
});

describe("toInvoiceResponse", () => {
  it("returns quantities as numbers", () => {
    const { lineItems } = toInvoiceResponse(
      detail({
        lines: [
          lineRow({ quantity: "1.000" }),
          lineRow({ position: 1, quantity: "12.500" }),
          lineRow({ position: 2, quantity: "0.001" }),
        ],
      }),
    );

    expect(lineItems.map((line) => line.quantity)).toEqual([1, 12.5, 0.001]);
  });

  it("orders lines by position", () => {
    const { lineItems } = toInvoiceResponse(
      detail({
        lines: [
          lineRow({ position: 2, description: "C" }),
          lineRow({ position: 0, description: "A" }),
          lineRow({ position: 1, description: "B" }),
        ],
      }),
    );

    expect(lineItems.map((line) => line.description)).toEqual(["A", "B", "C"]);
  });

  it("returns timestamps as ISO strings and unset ones as null", () => {
    expect(toInvoiceResponse(detail({ invoice: openRow() }))).toMatchObject({
      dueOn: "2027-01-14",
      sentAt: "2026-12-31T09:00:00.000Z",
      viewedAt: null,
      paidAt: null,
      voidedAt: null,
      createdAt: "2026-12-31T08:55:00.000Z",
      updatedAt: "2027-01-03T10:00:00.000Z",
    });
  });

  it.each([
    ["2027-01-14", false],
    ["2027-01-15", true],
  ])("on %s, an open invoice due 2027-01-14 has overdue = %s", (today, overdue) => {
    expect(toInvoiceResponse(detail({ invoice: openRow(), today })).overdue).toBe(overdue);
  });

  it("passes the public URL through", () => {
    const publicUrl = "https://app.lanx.example/p/invoices/token";

    expect(toInvoiceResponse(detail({ invoice: openRow(), publicUrl })).publicUrl).toBe(publicUrl);
  });

  it("returns only the documented fields: no owner, snapshots or token data", () => {
    const response = toInvoiceResponse(detail({ invoice: openRow(), lines: [lineRow()] }));

    expect(Object.keys(response).sort()).toEqual(Object.keys(invoiceResponseSchema.shape).sort());
    expect(Object.keys(response.lineItems[0] ?? {}).sort()).toEqual(
      ["amount", "description", "id", "kind", "quantity", "unitAmount"].sort(),
    );
    expect(JSON.stringify(response)).not.toMatch(/ciphertext|a{64}|client@example|studio@example/);
    expect(invoiceResponseSchema.safeParse(response).success).toBe(true);
  });
});

describe("toPublicInvoice", () => {
  const today = "2027-01-10";

  it("returns exactly the public fields, at every level", () => {
    const response = toPublicInvoice({
      invoice: openRow({ notes: "Thank you!", projectId: randomUUID(), viewedAt: updatedAt }),
      lines: [
        lineRow({ position: 1, description: "Stock photos", quantity: "2.500" }),
        lineRow({ kind: "milestone" }),
      ],
      today,
    });

    expect(response).toStrictEqual({
      number: "INV-0007",
      status: "open",
      overdue: false,
      currency: "USD",
      lineItems: [
        { description: "Design", quantity: 1, unitAmount: 50000, amount: 50000 },
        { description: "Stock photos", quantity: 2.5, unitAmount: 50000, amount: 50000 },
      ],
      subtotal: 53000,
      discount: 0,
      taxRateBps: 750,
      tax: 3975,
      total: 56975,
      amountPaid: 0,
      amountDue: 56975,
      dueOn: "2027-01-14",
      notes: "Thank you!",
      sentAt: "2026-12-31T09:00:00.000Z",
      paidAt: null,
      pdfReady: false,
      from: {
        businessName: "Studio",
        legalName: null,
        email: "studio@example.com",
        taxId: null,
        address,
        logoUrl: null,
      },
      to: { displayName: "Acme", email: "client@example.com", address, taxId: null },
    });
    expect(publicInvoiceResponseSchema.safeParse(response).success).toBe(true);
  });

  it("is overdue once the due date has passed", () => {
    const { overdue } = toPublicInvoice({ invoice: openRow(), lines: [], today: "2027-01-15" });

    expect(overdue).toBe(true);
  });

  it("reports the PDF as ready without its file id", () => {
    const pdfFileId = randomUUID();
    const response = toPublicInvoice({ invoice: openRow({ pdfFileId }), lines: [], today });

    expect(response.pdfReady).toBe(true);
    expect(JSON.stringify(response)).not.toContain(pdfFileId);
  });

  it("throws for an invoice that was never sent", () => {
    expect(() => toPublicInvoice({ invoice: invoiceRow(), lines: [], today })).toThrow(
      "has no snapshots",
    );
  });
});

describe("toDraftPatch", () => {
  it("keeps only the fields that were sent, without the lines", () => {
    expect(toDraftPatch({ discount: 0, dueOn: null, lineItems: [] })).toEqual({
      discount: 0,
      dueOn: null,
    });
  });

  it("stores blank notes as null", () => {
    expect(toDraftPatch({ notes: "" })).toEqual({ notes: null });
  });
});

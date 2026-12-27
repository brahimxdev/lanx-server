import type { DbExecutor } from "@/core/database/database.types.js";
import type { NewInvoice, NewInvoiceLine } from "@/modules/invoices/invoices.repository.js";
import {
  type InvoiceLineItemRow,
  type InvoiceRow,
  type NewInvoiceRow,
  invoiceLineItems,
  invoices,
} from "@/modules/invoices/invoices.tables.js";
import { buildClientSnapshot, buildSenderSnapshot, testPublicLinks } from "./proposals.js";

let sequence = 0;

export const buildInvoice = (
  ownerId: string,
  clientId: string,
  overrides: Partial<NewInvoice> = {},
): NewInvoice => ({
  projectId: null,
  number: `INV-${String(++sequence).padStart(4, "0")}`,
  currency: "USD",
  discount: 10000,
  taxRateBps: 750,
  subtotal: 200000,
  tax: 14250,
  total: 204250,
  amountDue: 204250,
  dueOn: null,
  notes: "Thank you!",
  ...overrides,
  ownerId,
  clientId,
});

export const buildInvoiceLines = (): NewInvoiceLine[] => [
  {
    kind: "custom",
    description: "Discovery workshop",
    quantity: "1.000",
    unitAmount: 150000,
    amount: 150000,
  },
  {
    kind: "custom",
    description: "Logo concepts",
    quantity: "2.000",
    unitAmount: 25000,
    amount: 50000,
  },
];

export interface InsertedInvoice {
  invoice: InvoiceRow;
  lines: InvoiceLineItemRow[];
}

export interface InsertedSentInvoice extends InsertedInvoice {
  token: string;
}

export interface InsertInvoiceOptions {
  lines?: NewInvoiceLine[];
}

export const insertInvoice = async (
  db: DbExecutor,
  ownerId: string,
  clientId: string,
  overrides: Partial<NewInvoiceRow> = {},
  { lines: lineInputs = buildInvoiceLines() }: InsertInvoiceOptions = {},
): Promise<InsertedInvoice> => {
  const [invoice] = await db
    .insert(invoices)
    .values({ ...buildInvoice(ownerId, clientId), ...overrides, ownerId, clientId })
    .returning();
  if (!invoice) throw new Error("insertInvoice returned no row");
  const lines =
    lineInputs.length === 0
      ? []
      : await db
          .insert(invoiceLineItems)
          .values(
            lineInputs.map((line, position) => ({
              ...line,
              ownerId,
              invoiceId: invoice.id,
              position,
            })),
          )
          .returning();
  return { invoice, lines };
};

export const insertOpenInvoice = async (
  db: DbExecutor,
  ownerId: string,
  clientId: string,
  overrides: Partial<NewInvoiceRow> = {},
  options: InsertInvoiceOptions = {},
): Promise<InsertedSentInvoice> => {
  const link = testPublicLinks.issue();
  const inserted = await insertInvoice(
    db,
    ownerId,
    clientId,
    {
      status: "open",
      sentAt: new Date(),
      dueOn: "2027-04-01",
      clientSnapshot: buildClientSnapshot(),
      senderSnapshot: { ...buildSenderSnapshot(), logoFileId: null },
      publicTokenHash: link.hash,
      publicTokenCiphertext: link.ciphertext,
      ...overrides,
    },
    options,
  );
  return { ...inserted, token: link.token };
};

export const insertPaidInvoice = async (
  db: DbExecutor,
  ownerId: string,
  clientId: string,
  overrides: Partial<NewInvoiceRow> = {},
  options: InsertInvoiceOptions = {},
): Promise<InsertedSentInvoice> =>
  insertOpenInvoice(
    db,
    ownerId,
    clientId,
    {
      status: "paid",
      amountPaid: overrides.total ?? 204250,
      amountDue: 0,
      paidAt: new Date(),
      ...overrides,
    },
    options,
  );

export const insertVoidInvoice = async (
  db: DbExecutor,
  ownerId: string,
  clientId: string,
  overrides: Partial<NewInvoiceRow> = {},
  options: InsertInvoiceOptions = {},
): Promise<InsertedSentInvoice> => {
  const voidedAt = new Date();
  return insertOpenInvoice(
    db,
    ownerId,
    clientId,
    { status: "void", voidedAt, publicTokenRevokedAt: voidedAt, ...overrides },
    options,
  );
};

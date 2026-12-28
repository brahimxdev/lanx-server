import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  char,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { maxLength } from "@/core/database/column-types.js";
import { clients } from "@/modules/clients/clients.tables.js";
import { files } from "@/modules/files/files.tables.js";
import { projects } from "@/modules/projects/projects.tables.js";
import { users } from "@/modules/users/users.tables.js";
import { INVOICE_LINE_KINDS, INVOICE_STATUSES } from "./domain/invoice-status.js";
import type { ClientSnapshot, SenderSnapshot } from "./invoices.schemas.js";

export const invoiceStatusEnum = pgEnum("invoice_status", INVOICE_STATUSES);
export const invoiceLineKindEnum = pgEnum("invoice_line_kind", INVOICE_LINE_KINDS);

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });
const minor = (name: string) => bigint(name, { mode: "number" });
const createdAt = () => timestamptz("created_at").notNull().defaultNow();
const updatedAt = () =>
  timestamptz("updated_at")
    .notNull()
    .defaultNow()
    .$onUpdate(() => sql`now()`);

export const invoices = pgTable(
  "invoices",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id),
    projectId: uuid("project_id").references((): AnyPgColumn => projects.id),
    number: text("number").notNull(),
    status: invoiceStatusEnum("status").notNull().default("draft"),
    currency: char("currency", { length: 3 }).notNull(),
    discount: minor("discount").notNull().default(0),
    taxRateBps: integer("tax_rate_bps").notNull().default(0),
    subtotal: minor("subtotal").notNull().default(0),
    tax: minor("tax").notNull().default(0),
    total: minor("total").notNull().default(0),
    amountPaid: minor("amount_paid").notNull().default(0),
    amountDue: minor("amount_due").notNull().default(0),
    dueOn: date("due_on", { mode: "string" }),
    notes: text("notes"),
    clientSnapshot: jsonb("client_snapshot").$type<ClientSnapshot>(),
    senderSnapshot: jsonb("sender_snapshot").$type<SenderSnapshot>(),
    publicTokenHash: text("public_token_hash"),
    publicTokenCiphertext: text("public_token_ciphertext"),
    publicTokenRevokedAt: timestamptz("public_token_revoked_at"),
    pdfFileId: uuid("pdf_file_id").references(() => files.id),
    sentAt: timestamptz("sent_at"),
    viewedAt: timestamptz("viewed_at"),
    paidAt: timestamptz("paid_at"),
    voidedAt: timestamptz("voided_at"),
    voidReason: text("void_reason"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("invoices_owner_id_idx").on(t.ownerId, t.id),
    index("invoices_owner_client_idx").on(t.ownerId, t.clientId, t.id),
    index("invoices_owner_project_idx").on(t.ownerId, t.projectId, t.id),
    index("invoices_owner_due_idx")
      .on(t.ownerId, t.dueOn)
      .where(sql`${t.status} = 'open'`),
    index("invoices_pdf_pending_idx")
      .on(t.sentAt)
      .where(sql`${t.pdfFileId} IS NULL AND ${t.status} IN ('open', 'paid')`),
    uniqueIndex("invoices_owner_number_key").on(t.ownerId, t.number),
    uniqueIndex("invoices_public_token_hash_key")
      .on(t.publicTokenHash)
      .where(sql`${t.publicTokenHash} IS NOT NULL`),
    maxLength("invoices", "number", t.number, 20),
    maxLength("invoices", "notes", t.notes, 5000),
    maxLength("invoices", "void_reason", t.voidReason, 1000),
    check("invoices_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check("invoices_tax_rate_bps_check", sql`${t.taxRateBps} BETWEEN 0 AND 10000`),
    check("invoices_public_token_hash_check", sql`${t.publicTokenHash} ~ '^[0-9a-f]{64}$'`),
    check(
      "invoices_amounts_check",
      sql`${t.discount} >= 0 AND ${t.subtotal} >= 0 AND ${t.tax} >= 0 AND ${t.discount} <= ${t.subtotal} AND ${t.total} = ${t.subtotal} - ${t.discount} + ${t.tax}`,
    ),
    check(
      "invoices_balance_check",
      sql`${t.amountPaid} BETWEEN 0 AND ${t.total} AND ${t.amountDue} = ${t.total} - ${t.amountPaid}`,
    ),
    check("invoices_unpaid_check", sql`${t.status} IN ('open', 'paid') OR ${t.amountPaid} = 0`),
    check(
      "invoices_sent_check",
      sql`${t.status} = 'draft' OR (${t.sentAt} IS NOT NULL AND ${t.dueOn} IS NOT NULL AND ${t.clientSnapshot} IS NOT NULL AND ${t.senderSnapshot} IS NOT NULL AND ${t.publicTokenHash} IS NOT NULL AND ${t.publicTokenCiphertext} IS NOT NULL AND ${t.total} > 0)`,
    ),
    check(
      "invoices_draft_check",
      sql`${t.status} <> 'draft' OR (${t.sentAt} IS NULL AND ${t.publicTokenHash} IS NULL AND ${t.pdfFileId} IS NULL)`,
    ),
    check(
      "invoices_paid_check",
      sql`(${t.status} = 'paid') = (${t.paidAt} IS NOT NULL) AND (${t.status} <> 'paid' OR ${t.amountDue} = 0) AND (${t.status} <> 'open' OR ${t.amountDue} > 0)`,
    ),
    check(
      "invoices_void_check",
      sql`(${t.status} = 'void') = (${t.voidedAt} IS NOT NULL) AND (${t.status} <> 'void' OR ${t.publicTokenRevokedAt} IS NOT NULL)`,
    ),
  ],
);

export const invoiceLineItems = pgTable(
  "invoice_line_items",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id, { onDelete: "cascade" }),
    kind: invoiceLineKindEnum("kind").notNull(),
    position: smallint("position").notNull(),
    description: text("description").notNull(),
    quantity: numeric("quantity", { precision: 12, scale: 3 }).notNull(),
    unitAmount: minor("unit_amount").notNull(),
    amount: minor("amount").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("invoice_line_items_invoice_position_key").on(t.invoiceId, t.position),
    uniqueIndex("invoice_line_items_milestone_key")
      .on(t.invoiceId)
      .where(sql`${t.kind} = 'milestone'`),
    index("invoice_line_items_owner_invoice_idx").on(t.ownerId, t.invoiceId),
    check("invoice_line_items_position_check", sql`${t.position} BETWEEN 0 AND 99`),
    check(
      "invoice_line_items_description_length_check",
      sql`char_length(${t.description}) BETWEEN 1 AND 1000`,
    ),
    check("invoice_line_items_quantity_check", sql`${t.quantity} > 0`),
    check("invoice_line_items_amounts_check", sql`${t.unitAmount} >= 0 AND ${t.amount} >= 0`),
    check(
      "invoice_line_items_milestone_check",
      sql`${t.kind} <> 'milestone' OR (${t.position} = 0 AND ${t.quantity} = 1)`,
    ),
  ],
);

export type InvoiceRow = typeof invoices.$inferSelect;
export type NewInvoiceRow = typeof invoices.$inferInsert;
export type InvoiceLineItemRow = typeof invoiceLineItems.$inferSelect;
export type NewInvoiceLineItemRow = typeof invoiceLineItems.$inferInsert;

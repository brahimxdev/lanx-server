import { sql } from "drizzle-orm";
import {
  bigint,
  char,
  check,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { maxLength } from "@/core/database/column-types.js";
import { invoices } from "@/modules/invoices/invoices.tables.js";
import { users } from "@/modules/users/users.tables.js";
import { PAYMENT_METHODS, PAYMENT_PROVIDERS } from "./domain/payment.js";

export const paymentProviderEnum = pgEnum("payment_provider", PAYMENT_PROVIDERS);
export const paymentMethodEnum = pgEnum("payment_method", PAYMENT_METHODS);

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

export const payments = pgTable(
  "payments",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // No cascade: a payment never disappears with its invoice.
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id),
    provider: paymentProviderEnum("provider").notNull(),
    method: paymentMethodEnum("method").notNull(),
    amount: bigint("amount", { mode: "number" }).notNull(),
    currency: char("currency", { length: 3 }).notNull(),
    paidAt: timestamptz("paid_at").notNull(),
    reference: text("reference"),
    note: text("note"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => sql`now()`),
  },
  (t) => [
    index("payments_owner_invoice_idx").on(t.ownerId, t.invoiceId, t.id),
    index("payments_owner_paid_at_idx").on(t.ownerId, t.paidAt),
    maxLength("payments", "reference", t.reference, 200),
    maxLength("payments", "note", t.note, 1000),
    check("payments_amount_check", sql`${t.amount} > 0`),
    check("payments_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
  ],
);

export type PaymentRow = typeof payments.$inferSelect;
export type NewPaymentRow = typeof payments.$inferInsert;

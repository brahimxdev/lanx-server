import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  char,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { maxLength } from "@/core/database/column-types.js";
import { invoices } from "@/modules/invoices/invoices.tables.js";
import { users } from "@/modules/users/users.tables.js";
import { CHECKOUT_STATUSES } from "./domain/checkout-status.js";
import { DISPUTE_STATUSES } from "./domain/dispute-status.js";
import { PAYMENT_ENTITY_TYPES, PAYMENT_METHODS, PAYMENT_PROVIDERS } from "./domain/payment.js";
import { REFUND_STATUSES } from "./domain/refund-status.js";

export const paymentProviderEnum = pgEnum("payment_provider", PAYMENT_PROVIDERS);
export const paymentMethodEnum = pgEnum("payment_method", PAYMENT_METHODS);
export const paymentEntityTypeEnum = pgEnum("payment_entity_type", PAYMENT_ENTITY_TYPES);
export const paymentCheckoutStatusEnum = pgEnum("payment_checkout_status", CHECKOUT_STATUSES);
export const paymentRefundStatusEnum = pgEnum("payment_refund_status", REFUND_STATUSES);
export const paymentDisputeStatusEnum = pgEnum("payment_dispute_status", DISPUTE_STATUSES);

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });
const minor = (name: string) => bigint(name, { mode: "number" });
const id = () =>
  uuid("id")
    .primaryKey()
    .default(sql`uuidv7()`);
const ownerId = () =>
  uuid("owner_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" });
const createdAt = () => timestamptz("created_at").notNull().defaultNow();
const updatedAt = () =>
  timestamptz("updated_at")
    .notNull()
    .defaultNow()
    .$onUpdate(() => sql`now()`);

export const paymentAccounts = pgTable(
  "payment_accounts",
  {
    id: id(),
    ownerId: ownerId(),
    providerAccountId: text("provider_account_id"),
    country: char("country", { length: 2 }).notNull(),
    entityType: paymentEntityTypeEnum("entity_type").notNull(),
    capabilities: jsonb("capabilities").$type<Record<string, string>>().notNull().default({}),
    requirementsDue: boolean("requirements_due").notNull().default(false),
    collectionReadyAt: timestamptz("collection_ready_at"),
    syncedAt: timestamptz("synced_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("payment_accounts_owner_id_key").on(t.ownerId),
    uniqueIndex("payment_accounts_provider_account_id_key")
      .on(t.providerAccountId)
      .where(sql`${t.providerAccountId} IS NOT NULL`),
    maxLength("payment_accounts", "provider_account_id", t.providerAccountId, 100),
    check("payment_accounts_country_check", sql`${t.country} ~ '^[A-Z]{2}$'`),
  ],
);

export const paymentCheckouts = pgTable(
  "payment_checkouts",
  {
    id: id(),
    ownerId: ownerId(),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id),
    paymentAccountId: uuid("payment_account_id")
      .notNull()
      .references(() => paymentAccounts.id),
    attempt: integer("attempt").notNull(),
    reference: text("reference").notNull(),
    providerCheckoutId: text("provider_checkout_id"),
    status: paymentCheckoutStatusEnum("status").notNull().default("creating"),
    amount: minor("amount").notNull(),
    currency: char("currency", { length: 3 }).notNull(),
    platformFee: minor("platform_fee").notNull().default(0),
    url: text("url"),
    expiresAt: timestamptz("expires_at"),
    nextCheckAt: timestamptz("next_check_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("payment_checkouts_owner_invoice_idx").on(t.ownerId, t.invoiceId, t.id),
    index("payment_checkouts_next_check_at_idx")
      .on(t.nextCheckAt)
      .where(sql`${t.nextCheckAt} IS NOT NULL`),
    uniqueIndex("payment_checkouts_invoice_attempt_key").on(t.invoiceId, t.attempt),
    uniqueIndex("payment_checkouts_reference_key").on(t.reference),
    uniqueIndex("payment_checkouts_provider_checkout_id_key")
      .on(t.providerCheckoutId)
      .where(sql`${t.providerCheckoutId} IS NOT NULL`),
    maxLength("payment_checkouts", "reference", t.reference, 128),
    maxLength("payment_checkouts", "provider_checkout_id", t.providerCheckoutId, 100),
    maxLength("payment_checkouts", "url", t.url, 2048),
    check("payment_checkouts_attempt_check", sql`${t.attempt} > 0`),
    check("payment_checkouts_amount_check", sql`${t.amount} > 0`),
    check("payment_checkouts_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check(
      "payment_checkouts_platform_fee_check",
      sql`${t.platformFee} >= 0 AND ${t.platformFee} < ${t.amount}`,
    ),
    check(
      "payment_checkouts_opened_check",
      sql`${t.status} IN ('creating', 'failed') OR (${t.providerCheckoutId} IS NOT NULL AND ${t.url} IS NOT NULL AND ${t.expiresAt} IS NOT NULL)`,
    ),
  ],
);

export const payments = pgTable(
  "payments",
  {
    id: id(),
    ownerId: ownerId(),
    // No cascade: a payment never disappears with its invoice.
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id),
    provider: paymentProviderEnum("provider").notNull(),
    method: paymentMethodEnum("method").notNull(),
    amount: minor("amount").notNull(),
    currency: char("currency", { length: 3 }).notNull(),
    paidAt: timestamptz("paid_at").notNull(),
    reference: text("reference"),
    note: text("note"),
    providerChargeId: text("provider_charge_id"),
    checkoutId: uuid("checkout_id").references(() => paymentCheckouts.id),
    refundedAmount: minor("refunded_amount").notNull().default(0),
    lostAmount: minor("lost_amount").notNull().default(0),
    providerUpdatedAt: timestamptz("provider_updated_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("payments_owner_invoice_idx").on(t.ownerId, t.invoiceId, t.id),
    index("payments_owner_paid_at_idx").on(t.ownerId, t.paidAt),
    uniqueIndex("payments_provider_charge_id_key")
      .on(t.providerChargeId)
      .where(sql`${t.providerChargeId} IS NOT NULL`),
    maxLength("payments", "reference", t.reference, 200),
    maxLength("payments", "note", t.note, 1000),
    maxLength("payments", "provider_charge_id", t.providerChargeId, 100),
    check("payments_amount_check", sql`${t.amount} > 0`),
    check("payments_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    // Never name 'bachs': Postgres refuses a new enum value in the transaction that adds it.
    check(
      "payments_provider_check",
      sql`(${t.provider} = 'manual') = (${t.providerChargeId} IS NULL) AND (${t.provider} = 'manual') = (${t.checkoutId} IS NULL)`,
    ),
    check(
      "payments_returned_check",
      sql`${t.refundedAmount} >= 0 AND ${t.lostAmount} >= 0 AND ${t.refundedAmount} + ${t.lostAmount} <= ${t.amount}`,
    ),
  ],
);

export const paymentRefunds = pgTable(
  "payment_refunds",
  {
    id: id(),
    ownerId: ownerId(),
    paymentId: uuid("payment_id")
      .notNull()
      .references(() => payments.id, { onDelete: "cascade" }),
    providerRefundId: text("provider_refund_id").notNull(),
    status: paymentRefundStatusEnum("status").notNull(),
    amount: minor("amount").notNull(),
    currency: char("currency", { length: 3 }).notNull(),
    completedAt: timestamptz("completed_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("payment_refunds_owner_payment_idx").on(t.ownerId, t.paymentId),
    uniqueIndex("payment_refunds_provider_refund_id_key").on(t.providerRefundId),
    maxLength("payment_refunds", "provider_refund_id", t.providerRefundId, 100),
    check("payment_refunds_amount_check", sql`${t.amount} > 0`),
    check("payment_refunds_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
  ],
);

export const paymentDisputes = pgTable(
  "payment_disputes",
  {
    id: id(),
    ownerId: ownerId(),
    paymentId: uuid("payment_id")
      .notNull()
      .references(() => payments.id, { onDelete: "cascade" }),
    providerDisputeId: text("provider_dispute_id").notNull(),
    status: paymentDisputeStatusEnum("status").notNull(),
    amount: minor("amount").notNull(),
    currency: char("currency", { length: 3 }).notNull(),
    reason: text("reason"),
    responseDeadlineAt: timestamptz("response_deadline_at"),
    providerUpdatedAt: timestamptz("provider_updated_at").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("payment_disputes_owner_payment_idx").on(t.ownerId, t.paymentId),
    index("payment_disputes_open_idx")
      .on(t.status)
      .where(sql`${t.status} IN ('needs_response', 'under_review')`),
    uniqueIndex("payment_disputes_provider_dispute_id_key").on(t.providerDisputeId),
    maxLength("payment_disputes", "provider_dispute_id", t.providerDisputeId, 100),
    maxLength("payment_disputes", "reason", t.reason, 200),
    check("payment_disputes_amount_check", sql`${t.amount} > 0`),
    check("payment_disputes_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
  ],
);

export type PaymentRow = typeof payments.$inferSelect;
export type NewPaymentRow = typeof payments.$inferInsert;
export type PaymentAccountRow = typeof paymentAccounts.$inferSelect;
export type NewPaymentAccountRow = typeof paymentAccounts.$inferInsert;
export type PaymentCheckoutRow = typeof paymentCheckouts.$inferSelect;
export type NewPaymentCheckoutRow = typeof paymentCheckouts.$inferInsert;
export type PaymentRefundRow = typeof paymentRefunds.$inferSelect;
export type NewPaymentRefundRow = typeof paymentRefunds.$inferInsert;
export type PaymentDisputeRow = typeof paymentDisputes.$inferSelect;
export type NewPaymentDisputeRow = typeof paymentDisputes.$inferInsert;

import { sql } from "drizzle-orm";
import {
  bigint,
  char,
  check,
  date,
  index,
  inet,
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
import { BILLING_TYPES, INVOICE_TRIGGERS } from "@/core/billing/index.js";
import { maxLength } from "@/core/database/column-types.js";
import { clients } from "@/modules/clients/clients.tables.js";
import { users } from "@/modules/users/users.tables.js";
import { PROPOSAL_STATUSES } from "./domain/proposal-status.js";
import type { ClientSnapshot, SenderSnapshot } from "./proposals.schemas.js";

export const proposalStatusEnum = pgEnum("proposal_status", PROPOSAL_STATUSES);
export const proposalBillingTypeEnum = pgEnum("proposal_billing_type", BILLING_TYPES);
export const milestoneInvoiceTriggerEnum = pgEnum("milestone_invoice_trigger", INVOICE_TRIGGERS);

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });
const minor = (name: string) => bigint(name, { mode: "number" });
const createdAt = () => timestamptz("created_at").notNull().defaultNow();
const updatedAt = () =>
  timestamptz("updated_at")
    .notNull()
    .defaultNow()
    .$onUpdate(() => sql`now()`);

export const proposals = pgTable(
  "proposals",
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
    number: text("number").notNull(),
    status: proposalStatusEnum("status").notNull().default("draft"),
    title: text("title").notNull(),
    summary: text("summary"),
    terms: text("terms"),
    currency: char("currency", { length: 3 }).notNull(),
    billingType: proposalBillingTypeEnum("billing_type").notNull().default("fixed"),
    discount: minor("discount").notNull().default(0),
    taxRateBps: integer("tax_rate_bps").notNull().default(0),
    subtotal: minor("subtotal").notNull().default(0),
    tax: minor("tax").notNull().default(0),
    total: minor("total").notNull().default(0),
    validUntilOn: date("valid_until_on", { mode: "string" }),
    expiresAt: timestamptz("expires_at"),
    revision: integer("revision").notNull().default(0),
    clientSnapshot: jsonb("client_snapshot").$type<ClientSnapshot>(),
    senderSnapshot: jsonb("sender_snapshot").$type<SenderSnapshot>(),
    publicTokenHash: text("public_token_hash"),
    publicTokenCiphertext: text("public_token_ciphertext"),
    publicTokenRevokedAt: timestamptz("public_token_revoked_at"),
    sentAt: timestamptz("sent_at"),
    viewedAt: timestamptz("viewed_at"),
    acceptedAt: timestamptz("accepted_at"),
    acceptedByName: text("accepted_by_name"),
    acceptedIp: inet("accepted_ip"),
    acceptedUserAgent: text("accepted_user_agent"),
    declinedAt: timestamptz("declined_at"),
    declineReason: text("decline_reason"),
    expiredAt: timestamptz("expired_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("proposals_owner_id_idx").on(t.ownerId, t.id),
    index("proposals_owner_client_idx").on(t.ownerId, t.clientId, t.id),
    uniqueIndex("proposals_owner_number_key").on(t.ownerId, t.number),
    uniqueIndex("proposals_public_token_hash_key")
      .on(t.publicTokenHash)
      .where(sql`${t.publicTokenHash} IS NOT NULL`),
    index("proposals_expiry_idx")
      .on(t.expiresAt)
      .where(sql`${t.status} = 'sent'`),
    maxLength("proposals", "number", t.number, 20),
    check("proposals_title_length_check", sql`char_length(${t.title}) BETWEEN 1 AND 200`),
    maxLength("proposals", "summary", t.summary, 10000),
    maxLength("proposals", "terms", t.terms, 10000),
    check(
      "proposals_accepted_by_name_length_check",
      sql`char_length(${t.acceptedByName}) BETWEEN 1 AND 200`,
    ),
    maxLength("proposals", "accepted_user_agent", t.acceptedUserAgent, 512),
    maxLength("proposals", "decline_reason", t.declineReason, 1000),
    check("proposals_public_token_hash_check", sql`${t.publicTokenHash} ~ '^[0-9a-f]{64}$'`),
    check("proposals_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check("proposals_tax_rate_bps_check", sql`${t.taxRateBps} BETWEEN 0 AND 10000`),
    check("proposals_revision_check", sql`${t.revision} >= 0`),
    check(
      "proposals_amounts_check",
      sql`${t.discount} >= 0 AND ${t.subtotal} >= 0 AND ${t.tax} >= 0 AND ${t.discount} <= ${t.subtotal} AND ${t.total} = ${t.subtotal} - ${t.discount} + ${t.tax}`,
    ),
    check(
      "proposals_sent_check",
      sql`${t.status} = 'draft' OR (${t.sentAt} IS NOT NULL AND ${t.clientSnapshot} IS NOT NULL AND ${t.senderSnapshot} IS NOT NULL AND ${t.publicTokenHash} IS NOT NULL AND ${t.publicTokenCiphertext} IS NOT NULL AND ${t.publicTokenRevokedAt} IS NULL AND ${t.revision} > 0)`,
    ),
    check(
      "proposals_accepted_check",
      sql`(${t.status} = 'accepted') = (${t.acceptedAt} IS NOT NULL) AND (${t.acceptedAt} IS NULL OR ${t.acceptedByName} IS NOT NULL)`,
    ),
    check(
      "proposals_declined_check",
      sql`(${t.status} = 'declined') = (${t.declinedAt} IS NOT NULL)`,
    ),
    check("proposals_expired_check", sql`(${t.status} = 'expired') = (${t.expiredAt} IS NOT NULL)`),
  ],
);

export const proposalLineItems = pgTable(
  "proposal_line_items",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    proposalId: uuid("proposal_id")
      .notNull()
      .references(() => proposals.id, { onDelete: "cascade" }),
    position: smallint("position").notNull(),
    description: text("description").notNull(),
    quantity: numeric("quantity", { precision: 12, scale: 3 }).notNull(),
    unitAmount: minor("unit_amount").notNull(),
    amount: minor("amount").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("proposal_line_items_proposal_position_key").on(t.proposalId, t.position),
    index("proposal_line_items_owner_proposal_idx").on(t.ownerId, t.proposalId),
    check("proposal_line_items_position_check", sql`${t.position} BETWEEN 0 AND 99`),
    check(
      "proposal_line_items_description_length_check",
      sql`char_length(${t.description}) BETWEEN 1 AND 1000`,
    ),
    check("proposal_line_items_quantity_check", sql`${t.quantity} > 0`),
    check("proposal_line_items_amounts_check", sql`${t.unitAmount} >= 0 AND ${t.amount} >= 0`),
  ],
);

export const proposalMilestones = pgTable(
  "proposal_milestones",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    proposalId: uuid("proposal_id")
      .notNull()
      .references(() => proposals.id, { onDelete: "cascade" }),
    position: smallint("position").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    amount: minor("amount").notNull(),
    dueOn: date("due_on", { mode: "string" }),
    invoiceTrigger: milestoneInvoiceTriggerEnum("invoice_trigger")
      .notNull()
      .default("on_completion"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("proposal_milestones_proposal_position_key").on(t.proposalId, t.position),
    index("proposal_milestones_owner_proposal_idx").on(t.ownerId, t.proposalId),
    check("proposal_milestones_position_check", sql`${t.position} BETWEEN 0 AND 49`),
    check("proposal_milestones_title_length_check", sql`char_length(${t.title}) BETWEEN 1 AND 200`),
    maxLength("proposal_milestones", "description", t.description, 1000),
    check("proposal_milestones_amount_check", sql`${t.amount} > 0`),
    check(
      "proposal_milestones_due_on_check",
      sql`${t.invoiceTrigger} <> 'on_due_date' OR ${t.dueOn} IS NOT NULL`,
    ),
  ],
);

export type ProposalRow = typeof proposals.$inferSelect;
export type NewProposalRow = typeof proposals.$inferInsert;
export type ProposalLineItemRow = typeof proposalLineItems.$inferSelect;
export type NewProposalLineItemRow = typeof proposalLineItems.$inferInsert;
export type ProposalMilestoneRow = typeof proposalMilestones.$inferSelect;
export type NewProposalMilestoneRow = typeof proposalMilestones.$inferInsert;

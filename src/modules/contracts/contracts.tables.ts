import { sql } from "drizzle-orm";
import {
  bigint,
  char,
  check,
  index,
  inet,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { BILLING_TYPES } from "@/core/billing/index.js";
import { maxLength } from "@/core/database/column-types.js";
import { clients } from "@/modules/clients/clients.tables.js";
import { files } from "@/modules/files/files.tables.js";
import { proposals } from "@/modules/proposals/proposals.tables.js";
import { users } from "@/modules/users/users.tables.js";
import type { ClientSnapshot, ScheduleItem, SenderSnapshot } from "./contracts.schemas.js";
import { CONTRACT_STATUSES } from "./domain/contract-status.js";
import { SIGNER_PARTIES } from "./domain/signature.js";

export const contractStatusEnum = pgEnum("contract_status", CONTRACT_STATUSES);
export const contractBillingTypeEnum = pgEnum("contract_billing_type", BILLING_TYPES);
export const contractSignerPartyEnum = pgEnum("contract_signer_party", SIGNER_PARTIES);

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => timestamptz("created_at").notNull().defaultNow();
const updatedAt = () =>
  timestamptz("updated_at")
    .notNull()
    .defaultNow()
    .$onUpdate(() => sql`now()`);

export const contracts = pgTable(
  "contracts",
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
    proposalId: uuid("proposal_id").references(() => proposals.id),
    number: text("number").notNull(),
    status: contractStatusEnum("status").notNull().default("draft"),
    revision: integer("revision").notNull().default(0),
    title: text("title").notNull(),
    scope: text("scope"),
    terms: text("terms"),
    currency: char("currency", { length: 3 }).notNull(),
    billingType: contractBillingTypeEnum("billing_type").notNull().default("fixed"),
    totalAmount: bigint("total_amount", { mode: "number" }).notNull().default(0),
    taxRateBps: integer("tax_rate_bps").notNull().default(0),
    milestoneSchedule: jsonb("milestone_schedule")
      .$type<ScheduleItem[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    clientSnapshot: jsonb("client_snapshot").$type<ClientSnapshot>(),
    senderSnapshot: jsonb("sender_snapshot").$type<SenderSnapshot>(),
    contentHash: char("content_hash", { length: 64 }),
    publicTokenHash: text("public_token_hash"),
    publicTokenCiphertext: text("public_token_ciphertext"),
    publicTokenRevokedAt: timestamptz("public_token_revoked_at"),
    sentAt: timestamptz("sent_at"),
    viewedAt: timestamptz("viewed_at"),
    signedAt: timestamptz("signed_at"),
    voidedAt: timestamptz("voided_at"),
    voidReason: text("void_reason"),
    signedPdfFileId: uuid("signed_pdf_file_id").references(() => files.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("contracts_owner_id_idx").on(t.ownerId, t.id),
    index("contracts_owner_client_idx").on(t.ownerId, t.clientId, t.id),
    uniqueIndex("contracts_owner_number_key").on(t.ownerId, t.number),
    uniqueIndex("contracts_public_token_hash_key")
      .on(t.publicTokenHash)
      .where(sql`${t.publicTokenHash} IS NOT NULL`),
    uniqueIndex("contracts_proposal_id_key")
      .on(t.proposalId)
      .where(sql`${t.proposalId} IS NOT NULL`),
    index("contracts_pdf_pending_idx")
      .on(t.signedAt)
      .where(sql`${t.status} = 'signed' AND ${t.signedPdfFileId} IS NULL`),
    maxLength("contracts", "number", t.number, 20),
    check("contracts_title_length_check", sql`char_length(${t.title}) BETWEEN 1 AND 200`),
    maxLength("contracts", "scope", t.scope, 120000),
    maxLength("contracts", "terms", t.terms, 10000),
    maxLength("contracts", "void_reason", t.voidReason, 1000),
    check("contracts_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check("contracts_tax_rate_bps_check", sql`${t.taxRateBps} BETWEEN 0 AND 10000`),
    check("contracts_revision_check", sql`${t.revision} >= 0`),
    check("contracts_total_amount_check", sql`${t.totalAmount} >= 0`),
    check("contracts_public_token_hash_check", sql`${t.publicTokenHash} ~ '^[0-9a-f]{64}$'`),
    check("contracts_content_hash_check", sql`${t.contentHash} ~ '^[0-9a-f]{64}$'`),
    check(
      "contracts_sent_check",
      sql`${t.status} IN ('draft', 'void') OR (${t.sentAt} IS NOT NULL AND ${t.clientSnapshot} IS NOT NULL AND ${t.senderSnapshot} IS NOT NULL AND ${t.contentHash} IS NOT NULL AND ${t.publicTokenHash} IS NOT NULL AND ${t.publicTokenCiphertext} IS NOT NULL AND ${t.publicTokenRevokedAt} IS NULL AND ${t.revision} > 0)`,
    ),
    check("contracts_draft_check", sql`${t.status} <> 'draft' OR ${t.contentHash} IS NULL`),
    check("contracts_signed_check", sql`(${t.status} = 'signed') = (${t.signedAt} IS NOT NULL)`),
    check("contracts_void_check", sql`(${t.status} = 'void') = (${t.voidedAt} IS NOT NULL)`),
    check("contracts_pdf_check", sql`${t.signedPdfFileId} IS NULL OR ${t.status} = 'signed'`),
  ],
);

export const contractSignatures = pgTable(
  "contract_signatures",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    contractId: uuid("contract_id")
      .notNull()
      .references(() => contracts.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    party: contractSignerPartyEnum("party").notNull(),
    signerName: text("signer_name").notNull(),
    signerEmail: text("signer_email").notNull(),
    signedAt: timestamptz("signed_at").notNull(),
    ip: inet("ip"),
    userAgent: text("user_agent"),
    consentVersion: text("consent_version").notNull(),
    contentHash: char("content_hash", { length: 64 }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("contract_signatures_contract_revision_party_key").on(
      t.contractId,
      t.revision,
      t.party,
    ),
    index("contract_signatures_owner_contract_idx").on(t.ownerId, t.contractId),
    check("contract_signatures_revision_check", sql`${t.revision} > 0`),
    check(
      "contract_signatures_signer_name_length_check",
      sql`char_length(${t.signerName}) BETWEEN 1 AND 200`,
    ),
    maxLength("contract_signatures", "signer_email", t.signerEmail, 320),
    maxLength("contract_signatures", "user_agent", t.userAgent, 512),
    maxLength("contract_signatures", "consent_version", t.consentVersion, 32),
    check("contract_signatures_content_hash_check", sql`${t.contentHash} ~ '^[0-9a-f]{64}$'`),
  ],
);

export type ContractRow = typeof contracts.$inferSelect;
export type NewContractRow = typeof contracts.$inferInsert;
export type ContractSignatureRow = typeof contractSignatures.$inferSelect;
export type NewContractSignatureRow = typeof contractSignatures.$inferInsert;

import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  char,
  check,
  date,
  index,
  integer,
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
import { contracts } from "@/modules/contracts/contracts.tables.js";
import { invoices } from "@/modules/invoices/invoices.tables.js";
import { users } from "@/modules/users/users.tables.js";
import { MILESTONE_STATUSES } from "./domain/milestone-status.js";
import { PROJECT_STATUSES } from "./domain/project-status.js";

export const projectStatusEnum = pgEnum("project_status", PROJECT_STATUSES);
export const projectBillingTypeEnum = pgEnum("project_billing_type", BILLING_TYPES);
// Prefixed because proposals owns the Postgres type milestone_invoice_trigger.
export const projectMilestoneInvoiceTriggerEnum = pgEnum(
  "project_milestone_invoice_trigger",
  INVOICE_TRIGGERS,
);
export const milestoneStatusEnum = pgEnum("milestone_status", MILESTONE_STATUSES);

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });
const minor = (name: string) => bigint(name, { mode: "number" });
const createdAt = () => timestamptz("created_at").notNull().defaultNow();
const updatedAt = () =>
  timestamptz("updated_at")
    .notNull()
    .defaultNow()
    .$onUpdate(() => sql`now()`);

export const projects = pgTable(
  "projects",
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
    contractId: uuid("contract_id").references(() => contracts.id),
    title: text("title").notNull(),
    description: text("description"),
    currency: char("currency", { length: 3 }).notNull(),
    billingType: projectBillingTypeEnum("billing_type").notNull(),
    totalAmount: minor("total_amount").notNull(),
    taxRateBps: integer("tax_rate_bps").notNull().default(0),
    status: projectStatusEnum("status").notNull().default("active"),
    completedAt: timestamptz("completed_at"),
    archivedAt: timestamptz("archived_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("projects_owner_id_idx").on(t.ownerId, t.id),
    index("projects_owner_client_idx").on(t.ownerId, t.clientId, t.id),
    uniqueIndex("projects_contract_id_key")
      .on(t.contractId)
      .where(sql`${t.contractId} IS NOT NULL`),
    check("projects_title_length_check", sql`char_length(${t.title}) BETWEEN 1 AND 200`),
    maxLength("projects", "description", t.description, 5000),
    check("projects_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check("projects_total_amount_check", sql`${t.totalAmount} > 0`),
    check("projects_tax_rate_bps_check", sql`${t.taxRateBps} BETWEEN 0 AND 10000`),
    check(
      "projects_completed_check",
      sql`${t.status} = 'archived' OR (${t.status} = 'completed') = (${t.completedAt} IS NOT NULL)`,
    ),
    check(
      "projects_archived_check",
      sql`(${t.status} = 'archived') = (${t.archivedAt} IS NOT NULL)`,
    ),
  ],
);

export const milestones = pgTable(
  "milestones",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    position: smallint("position").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    amount: minor("amount").notNull(),
    dueOn: date("due_on", { mode: "string" }),
    invoiceTrigger: projectMilestoneInvoiceTriggerEnum("invoice_trigger")
      .notNull()
      .default("on_completion"),
    status: milestoneStatusEnum("status").notNull().default("pending"),
    completedAt: timestamptz("completed_at"),
    invoiceId: uuid("invoice_id").references((): AnyPgColumn => invoices.id),
    autoInvoiceHandledAt: timestamptz("auto_invoice_handled_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("milestones_project_position_key").on(t.projectId, t.position),
    uniqueIndex("milestones_invoice_id_key")
      .on(t.invoiceId)
      .where(sql`${t.invoiceId} IS NOT NULL`),
    index("milestones_owner_project_idx").on(t.ownerId, t.projectId),
    index("milestones_auto_invoice_idx")
      .on(t.id)
      .where(sql`${t.invoiceId} IS NULL AND ${t.autoInvoiceHandledAt} IS NULL`),
    check("milestones_position_check", sql`${t.position} BETWEEN 0 AND 99`),
    check("milestones_title_length_check", sql`char_length(${t.title}) BETWEEN 1 AND 200`),
    maxLength("milestones", "description", t.description, 1000),
    check("milestones_amount_check", sql`${t.amount} > 0`),
    check(
      "milestones_due_on_check",
      sql`${t.invoiceTrigger} <> 'on_due_date' OR ${t.dueOn} IS NOT NULL`,
    ),
    check(
      "milestones_completed_check",
      sql`(${t.status} = 'completed') = (${t.completedAt} IS NOT NULL)`,
    ),
  ],
);

export type ProjectRow = typeof projects.$inferSelect;
export type NewProjectRow = typeof projects.$inferInsert;
export type MilestoneRow = typeof milestones.$inferSelect;
export type NewMilestoneRow = typeof milestones.$inferInsert;

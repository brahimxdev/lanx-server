import { type SQL, sql } from "drizzle-orm";
import { char, check, index, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { citext, maxLength } from "@/core/database/column-types.js";
import { users } from "@/modules/users/users.tables.js";
import { CLIENT_STATUSES } from "./domain/client-status.js";

export const clientStatusEnum = pgEnum("client_status", CLIENT_STATUSES);

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

export const clients = pgTable(
  "clients",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: clientStatusEnum("status").notNull().default("active"),
    /** A company, a person, or both: `company_name` or `first_name` is set (the name check). */
    companyName: text("company_name"),
    firstName: text("first_name"),
    lastName: text("last_name"),
    /**
     * What lists show and sort by: the company, else the person's full name. The last `''` never
     * shows (the name check refuses a row with neither name); it keeps the column non-null, so
     * Postgres reports that check rather than a NOT NULL violation, which it tests first.
     */
    displayName: text("display_name")
      .notNull()
      .generatedAlwaysAs(
        (): SQL =>
          sql`COALESCE(${clients.companyName}, ${clients.firstName} || COALESCE(' ' || ${clients.lastName}, ''), '')`,
      ),
    email: citext("email"),
    phone: text("phone"),
    addressLine1: text("address_line1"),
    addressLine2: text("address_line2"),
    city: text("city"),
    region: text("region"),
    postalCode: text("postal_code"),
    country: char("country", { length: 2 }),
    taxId: text("tax_id"),
    /** Private: never on a public DTO, PDF or email. */
    notes: text("notes"),
    archivedAt: timestamptz("archived_at"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => sql`now()`),
  },
  (t) => [
    index("clients_owner_id_idx").on(t.ownerId, t.id),
    index("clients_owner_display_name_idx").on(t.ownerId, sql`lower(${t.displayName})`, t.id),
    check(
      "clients_name_required_check",
      sql`${t.companyName} IS NOT NULL OR ${t.firstName} IS NOT NULL`,
    ),
    check(
      "clients_company_name_length_check",
      sql`char_length(${t.companyName}) BETWEEN 1 AND 200`,
    ),
    check("clients_first_name_length_check", sql`char_length(${t.firstName}) BETWEEN 1 AND 100`),
    maxLength("clients", "last_name", t.lastName, 100),
    maxLength("clients", "email", t.email, 254),
    maxLength("clients", "phone", t.phone, 40),
    maxLength("clients", "address_line1", t.addressLine1, 200),
    maxLength("clients", "address_line2", t.addressLine2, 200),
    maxLength("clients", "city", t.city, 100),
    maxLength("clients", "region", t.region, 100),
    maxLength("clients", "postal_code", t.postalCode, 20),
    maxLength("clients", "tax_id", t.taxId, 50),
    maxLength("clients", "notes", t.notes, 5000),
    check("clients_country_check", sql`${t.country} ~ '^[A-Z]{2}$'`),
    check(
      "clients_archived_check",
      sql`(${t.status} = 'archived') = (${t.archivedAt} IS NOT NULL)`,
    ),
  ],
);

export type ClientRow = typeof clients.$inferSelect;
export type NewClientRow = typeof clients.$inferInsert;

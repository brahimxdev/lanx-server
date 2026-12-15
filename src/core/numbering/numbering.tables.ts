import { sql } from "drizzle-orm";
import { check, integer, pgEnum, pgTable, primaryKey, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "@/modules/users/users.tables.js";
import { DOCUMENT_KINDS } from "./document-number.js";

export const documentKindEnum = pgEnum("document_kind", DOCUMENT_KINDS);

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

export const documentSequences = pgTable(
  "document_sequences",
  {
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: documentKindEnum("kind").notNull(),
    lastValue: integer("last_value").notNull(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => sql`now()`),
  },
  (t) => [
    primaryKey({ name: "document_sequences_pkey", columns: [t.ownerId, t.kind] }),
    check("document_sequences_last_value_check", sql`${t.lastValue} > 0`),
  ],
);

export type DocumentSequenceRow = typeof documentSequences.$inferSelect;

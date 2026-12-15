import { sql } from "drizzle-orm";
import { check, index, jsonb, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { maxLength } from "@/core/database/column-types.js";
import { users } from "@/modules/users/users.tables.js";
import {
  ACTIVITY_ACTORS,
  ACTIVITY_SUBJECT_TYPES,
  type ActivityData,
  MAX_ACTIVITY_ACTION_LENGTH,
} from "./activity-types.js";

export const activitySubjectTypeEnum = pgEnum("activity_subject_type", ACTIVITY_SUBJECT_TYPES);
export const activityActorEnum = pgEnum("activity_actor", ACTIVITY_ACTORS);

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

export const activityEvents = pgTable(
  "activity_events",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    subjectType: activitySubjectTypeEnum("subject_type").notNull(),
    subjectId: uuid("subject_id").notNull(),
    action: text("action").notNull(),
    actor: activityActorEnum("actor").notNull(),
    data: jsonb("data").$type<ActivityData>().notNull().default({}),
    occurredAt: timestamptz("occurred_at").notNull(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => sql`now()`),
  },
  (t) => [
    index("activity_events_owner_subject_idx").on(t.ownerId, t.subjectType, t.subjectId, t.id),
    check("activity_events_action_check", sql`${t.action} ~ '^[a-z_]+\\.[a-z_]+$'`),
    maxLength("activity_events", "action", t.action, MAX_ACTIVITY_ACTION_LENGTH),
  ],
);

export type ActivityEventRow = typeof activityEvents.$inferSelect;
export type NewActivityEventRow = typeof activityEvents.$inferInsert;

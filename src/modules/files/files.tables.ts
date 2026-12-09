import { isNotNull, isNull, sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { FILE_PURPOSE_VALUES, FILE_SOURCES, FILE_VISIBILITIES } from "@/core/storage/index.js";
import { users } from "@/modules/users/users.tables.js";
import { FILE_REJECTION_REASONS, FILE_STATUSES } from "./domain/file-status.js";

export const filePurposeEnum = pgEnum("file_purpose", FILE_PURPOSE_VALUES);

export const fileVisibilityEnum = pgEnum("file_visibility", FILE_VISIBILITIES);

export const fileSourceEnum = pgEnum("file_source", FILE_SOURCES);

export const fileStatusEnum = pgEnum("file_status", FILE_STATUSES);

export const fileRejectionReasonEnum = pgEnum("file_rejection_reason", FILE_REJECTION_REASONS);

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

export const files = pgTable(
  "files",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id),
    purpose: filePurposeEnum("purpose").notNull(),
    visibility: fileVisibilityEnum("visibility").notNull(),
    source: fileSourceEnum("source").notNull(),
    status: fileStatusEnum("status").notNull().default("pending"),
    originalName: text("original_name").notNull(),
    declaredContentType: text("declared_content_type").notNull(),
    declaredSizeBytes: bigint("declared_size_bytes", { mode: "number" }).notNull(),
    contentType: text("content_type"),
    sizeBytes: bigint("size_bytes", { mode: "number" }),
    checksumSha256: text("checksum_sha256"),
    width: integer("width"),
    height: integer("height"),
    stagingKey: text("staging_key"),
    storageKey: text("storage_key"),
    rejectionReason: fileRejectionReasonEnum("rejection_reason"),
    attachedToType: text("attached_to_type"),
    attachedToId: uuid("attached_to_id"),
    attachedAt: timestamptz("attached_at"),
    uploadExpiresAt: timestamptz("upload_expires_at"),
    completedAt: timestamptz("completed_at"),
    readyAt: timestamptz("ready_at"),
    deletedAt: timestamptz("deleted_at"),
    purgedAt: timestamptz("purged_at"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => sql`now()`),
  },
  (t) => [
    index("files_owner_id_status_idx").on(t.ownerId, t.status),
    index("files_status_updated_at_idx").on(t.status, t.updatedAt),
    uniqueIndex("files_storage_key_key").on(t.storageKey).where(isNotNull(t.storageKey)),
    index("files_attached_to_idx").on(t.attachedToType, t.attachedToId),
    index("files_purge_idx").on(t.deletedAt).where(isNull(t.purgedAt)),
    check("files_original_name_length_check", sql`char_length(${t.originalName}) <= 255`),
    check(
      "files_ready_fields_check",
      sql`${t.status} <> 'ready' OR (${t.storageKey} IS NOT NULL AND ${t.contentType} IS NOT NULL
        AND ${t.sizeBytes} IS NOT NULL AND ${t.checksumSha256} IS NOT NULL AND ${t.readyAt} IS NOT NULL)`,
    ),
    check(
      "files_attachment_check",
      sql`(${t.attachedToType} IS NULL) = (${t.attachedToId} IS NULL)`,
    ),
  ],
);

export type FileRow = typeof files.$inferSelect;
export type NewFileRow = typeof files.$inferInsert;

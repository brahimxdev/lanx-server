CREATE TYPE "file_purpose" AS ENUM('avatar', 'logo', 'receipt', 'invoice_pdf', 'contract_pdf');--> statement-breakpoint
CREATE TYPE "file_rejection_reason" AS ENUM('upload_mismatch', 'type_not_allowed', 'type_mismatch', 'image_too_large', 'pdf_encrypted', 'corrupt', 'processing_failed');--> statement-breakpoint
CREATE TYPE "file_source" AS ENUM('upload', 'system');--> statement-breakpoint
CREATE TYPE "file_status" AS ENUM('pending', 'processing', 'ready', 'rejected', 'expired', 'deleted');--> statement-breakpoint
CREATE TYPE "file_visibility" AS ENUM('private', 'public');--> statement-breakpoint
CREATE TABLE "files" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"owner_id" uuid NOT NULL,
	"purpose" "file_purpose" NOT NULL,
	"visibility" "file_visibility" NOT NULL,
	"source" "file_source" NOT NULL,
	"status" "file_status" DEFAULT 'pending'::"file_status" NOT NULL,
	"original_name" text NOT NULL,
	"declared_content_type" text NOT NULL,
	"declared_size_bytes" bigint NOT NULL,
	"content_type" text,
	"size_bytes" bigint,
	"checksum_sha256" text,
	"width" integer,
	"height" integer,
	"staging_key" text,
	"storage_key" text,
	"rejection_reason" "file_rejection_reason",
	"attached_to_type" text,
	"attached_to_id" uuid,
	"attached_at" timestamp with time zone,
	"upload_expires_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"ready_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"purged_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "files_original_name_length_check" CHECK (char_length("original_name") <= 255),
	CONSTRAINT "files_ready_fields_check" CHECK ("status" <> 'ready' OR ("storage_key" IS NOT NULL AND "content_type" IS NOT NULL
        AND "size_bytes" IS NOT NULL AND "checksum_sha256" IS NOT NULL AND "ready_at" IS NOT NULL)),
	CONSTRAINT "files_attachment_check" CHECK (("attached_to_type" IS NULL) = ("attached_to_id" IS NULL))
);
--> statement-breakpoint
CREATE INDEX "files_owner_id_status_idx" ON "files" ("owner_id","status");--> statement-breakpoint
CREATE INDEX "files_status_updated_at_idx" ON "files" ("status","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "files_storage_key_key" ON "files" ("storage_key") WHERE ("storage_key" is not null);--> statement-breakpoint
CREATE INDEX "files_attached_to_idx" ON "files" ("attached_to_type","attached_to_id");--> statement-breakpoint
CREATE INDEX "files_purge_idx" ON "files" ("deleted_at") WHERE ("purged_at" is null);--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_owner_id_users_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id");
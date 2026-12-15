CREATE TYPE "document_kind" AS ENUM('proposal');--> statement-breakpoint
CREATE TYPE "activity_actor" AS ENUM('owner', 'client', 'system');--> statement-breakpoint
CREATE TYPE "activity_subject_type" AS ENUM('proposal');--> statement-breakpoint
CREATE TABLE "document_sequences" (
	"owner_id" uuid,
	"kind" "document_kind",
	"last_value" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_sequences_pkey" PRIMARY KEY("owner_id","kind"),
	CONSTRAINT "document_sequences_last_value_check" CHECK ("last_value" > 0)
);
--> statement-breakpoint
CREATE TABLE "activity_events" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"owner_id" uuid NOT NULL,
	"subject_type" "activity_subject_type" NOT NULL,
	"subject_id" uuid NOT NULL,
	"action" text NOT NULL,
	"actor" "activity_actor" NOT NULL,
	"data" jsonb DEFAULT '{}' NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "activity_events_action_check" CHECK ("action" ~ '^[a-z_]+\.[a-z_]+$'),
	CONSTRAINT "activity_events_action_length_check" CHECK (char_length("action") <= 64)
);
--> statement-breakpoint
CREATE INDEX "activity_events_owner_subject_idx" ON "activity_events" ("owner_id","subject_type","subject_id","id");--> statement-breakpoint
ALTER TABLE "document_sequences" ADD CONSTRAINT "document_sequences_owner_id_users_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "activity_events" ADD CONSTRAINT "activity_events_owner_id_users_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE;
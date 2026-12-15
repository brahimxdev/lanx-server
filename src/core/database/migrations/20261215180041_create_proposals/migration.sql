CREATE TYPE "milestone_invoice_trigger" AS ENUM('on_completion', 'on_due_date');--> statement-breakpoint
CREATE TYPE "proposal_billing_type" AS ENUM('fixed', 'milestone');--> statement-breakpoint
CREATE TYPE "proposal_status" AS ENUM('draft', 'sent', 'accepted', 'declined', 'expired');--> statement-breakpoint
CREATE TABLE "proposal_line_items" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"owner_id" uuid NOT NULL,
	"proposal_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	"description" text NOT NULL,
	"quantity" numeric(12,3) NOT NULL,
	"unit_amount" bigint NOT NULL,
	"amount" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "proposal_line_items_position_check" CHECK ("position" BETWEEN 0 AND 99),
	CONSTRAINT "proposal_line_items_description_length_check" CHECK (char_length("description") BETWEEN 1 AND 1000),
	CONSTRAINT "proposal_line_items_quantity_check" CHECK ("quantity" > 0),
	CONSTRAINT "proposal_line_items_amounts_check" CHECK ("unit_amount" >= 0 AND "amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "proposal_milestones" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"owner_id" uuid NOT NULL,
	"proposal_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"amount" bigint NOT NULL,
	"due_on" date,
	"invoice_trigger" "milestone_invoice_trigger" DEFAULT 'on_completion'::"milestone_invoice_trigger" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "proposal_milestones_position_check" CHECK ("position" BETWEEN 0 AND 49),
	CONSTRAINT "proposal_milestones_title_length_check" CHECK (char_length("title") BETWEEN 1 AND 200),
	CONSTRAINT "proposal_milestones_description_length_check" CHECK (char_length("description") <= 1000),
	CONSTRAINT "proposal_milestones_amount_check" CHECK ("amount" > 0),
	CONSTRAINT "proposal_milestones_due_on_check" CHECK ("invoice_trigger" <> 'on_due_date' OR "due_on" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "proposals" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"owner_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"number" text NOT NULL,
	"status" "proposal_status" DEFAULT 'draft'::"proposal_status" NOT NULL,
	"title" text NOT NULL,
	"summary" text,
	"terms" text,
	"currency" char(3) NOT NULL,
	"billing_type" "proposal_billing_type" DEFAULT 'fixed'::"proposal_billing_type" NOT NULL,
	"discount" bigint DEFAULT 0 NOT NULL,
	"tax_rate_bps" integer DEFAULT 0 NOT NULL,
	"subtotal" bigint DEFAULT 0 NOT NULL,
	"tax" bigint DEFAULT 0 NOT NULL,
	"total" bigint DEFAULT 0 NOT NULL,
	"valid_until_on" date,
	"expires_at" timestamp with time zone,
	"revision" integer DEFAULT 0 NOT NULL,
	"client_snapshot" jsonb,
	"sender_snapshot" jsonb,
	"public_token_hash" text,
	"public_token_ciphertext" text,
	"public_token_revoked_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"viewed_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"accepted_by_name" text,
	"accepted_ip" inet,
	"accepted_user_agent" text,
	"declined_at" timestamp with time zone,
	"decline_reason" text,
	"expired_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "proposals_number_length_check" CHECK (char_length("number") <= 20),
	CONSTRAINT "proposals_title_length_check" CHECK (char_length("title") BETWEEN 1 AND 200),
	CONSTRAINT "proposals_summary_length_check" CHECK (char_length("summary") <= 10000),
	CONSTRAINT "proposals_terms_length_check" CHECK (char_length("terms") <= 10000),
	CONSTRAINT "proposals_accepted_by_name_length_check" CHECK (char_length("accepted_by_name") BETWEEN 1 AND 200),
	CONSTRAINT "proposals_accepted_user_agent_length_check" CHECK (char_length("accepted_user_agent") <= 512),
	CONSTRAINT "proposals_decline_reason_length_check" CHECK (char_length("decline_reason") <= 1000),
	CONSTRAINT "proposals_public_token_hash_check" CHECK ("public_token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "proposals_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "proposals_tax_rate_bps_check" CHECK ("tax_rate_bps" BETWEEN 0 AND 10000),
	CONSTRAINT "proposals_revision_check" CHECK ("revision" >= 0),
	CONSTRAINT "proposals_amounts_check" CHECK ("discount" >= 0 AND "subtotal" >= 0 AND "tax" >= 0 AND "discount" <= "subtotal" AND "total" = "subtotal" - "discount" + "tax"),
	CONSTRAINT "proposals_sent_check" CHECK ("status" = 'draft' OR ("sent_at" IS NOT NULL AND "client_snapshot" IS NOT NULL AND "sender_snapshot" IS NOT NULL AND "public_token_hash" IS NOT NULL AND "public_token_ciphertext" IS NOT NULL AND "public_token_revoked_at" IS NULL AND "revision" > 0)),
	CONSTRAINT "proposals_accepted_check" CHECK (("status" = 'accepted') = ("accepted_at" IS NOT NULL) AND ("accepted_at" IS NULL OR "accepted_by_name" IS NOT NULL)),
	CONSTRAINT "proposals_declined_check" CHECK (("status" = 'declined') = ("declined_at" IS NOT NULL)),
	CONSTRAINT "proposals_expired_check" CHECK (("status" = 'expired') = ("expired_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "proposal_line_items_proposal_position_key" ON "proposal_line_items" ("proposal_id","position");--> statement-breakpoint
CREATE INDEX "proposal_line_items_owner_proposal_idx" ON "proposal_line_items" ("owner_id","proposal_id");--> statement-breakpoint
CREATE UNIQUE INDEX "proposal_milestones_proposal_position_key" ON "proposal_milestones" ("proposal_id","position");--> statement-breakpoint
CREATE INDEX "proposal_milestones_owner_proposal_idx" ON "proposal_milestones" ("owner_id","proposal_id");--> statement-breakpoint
CREATE INDEX "proposals_owner_id_idx" ON "proposals" ("owner_id","id");--> statement-breakpoint
CREATE INDEX "proposals_owner_client_idx" ON "proposals" ("owner_id","client_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "proposals_owner_number_key" ON "proposals" ("owner_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "proposals_public_token_hash_key" ON "proposals" ("public_token_hash") WHERE "public_token_hash" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "proposals_expiry_idx" ON "proposals" ("expires_at") WHERE "status" = 'sent';--> statement-breakpoint
ALTER TABLE "proposal_line_items" ADD CONSTRAINT "proposal_line_items_owner_id_users_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "proposal_line_items" ADD CONSTRAINT "proposal_line_items_proposal_id_proposals_id_fkey" FOREIGN KEY ("proposal_id") REFERENCES "proposals"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "proposal_milestones" ADD CONSTRAINT "proposal_milestones_owner_id_users_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "proposal_milestones" ADD CONSTRAINT "proposal_milestones_proposal_id_proposals_id_fkey" FOREIGN KEY ("proposal_id") REFERENCES "proposals"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_owner_id_users_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_client_id_clients_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id");
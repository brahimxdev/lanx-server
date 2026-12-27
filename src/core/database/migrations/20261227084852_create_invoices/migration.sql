CREATE TYPE "invoice_line_kind" AS ENUM('milestone', 'custom');--> statement-breakpoint
CREATE TYPE "invoice_status" AS ENUM('draft', 'open', 'paid', 'void');--> statement-breakpoint
CREATE TABLE "invoice_line_items" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"owner_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"kind" "invoice_line_kind" NOT NULL,
	"position" smallint NOT NULL,
	"description" text NOT NULL,
	"quantity" numeric(12,3) NOT NULL,
	"unit_amount" bigint NOT NULL,
	"amount" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoice_line_items_position_check" CHECK ("position" BETWEEN 0 AND 99),
	CONSTRAINT "invoice_line_items_description_length_check" CHECK (char_length("description") BETWEEN 1 AND 1000),
	CONSTRAINT "invoice_line_items_quantity_check" CHECK ("quantity" > 0),
	CONSTRAINT "invoice_line_items_amounts_check" CHECK ("unit_amount" >= 0 AND "amount" >= 0),
	CONSTRAINT "invoice_line_items_milestone_check" CHECK ("kind" <> 'milestone' OR ("position" = 0 AND "quantity" = 1))
);
--> statement-breakpoint
CREATE TABLE "invoices" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"owner_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"project_id" uuid,
	"number" text NOT NULL,
	"status" "invoice_status" DEFAULT 'draft'::"invoice_status" NOT NULL,
	"currency" char(3) NOT NULL,
	"discount" bigint DEFAULT 0 NOT NULL,
	"tax_rate_bps" integer DEFAULT 0 NOT NULL,
	"subtotal" bigint DEFAULT 0 NOT NULL,
	"tax" bigint DEFAULT 0 NOT NULL,
	"total" bigint DEFAULT 0 NOT NULL,
	"amount_paid" bigint DEFAULT 0 NOT NULL,
	"amount_due" bigint DEFAULT 0 NOT NULL,
	"due_on" date,
	"notes" text,
	"client_snapshot" jsonb,
	"sender_snapshot" jsonb,
	"public_token_hash" text,
	"public_token_ciphertext" text,
	"public_token_revoked_at" timestamp with time zone,
	"pdf_file_id" uuid,
	"sent_at" timestamp with time zone,
	"viewed_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"voided_at" timestamp with time zone,
	"void_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoices_number_length_check" CHECK (char_length("number") <= 20),
	CONSTRAINT "invoices_notes_length_check" CHECK (char_length("notes") <= 5000),
	CONSTRAINT "invoices_void_reason_length_check" CHECK (char_length("void_reason") <= 1000),
	CONSTRAINT "invoices_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "invoices_tax_rate_bps_check" CHECK ("tax_rate_bps" BETWEEN 0 AND 10000),
	CONSTRAINT "invoices_public_token_hash_check" CHECK ("public_token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "invoices_amounts_check" CHECK ("discount" >= 0 AND "subtotal" >= 0 AND "tax" >= 0 AND "discount" <= "subtotal" AND "total" = "subtotal" - "discount" + "tax"),
	CONSTRAINT "invoices_balance_check" CHECK ("amount_paid" BETWEEN 0 AND "total" AND "amount_due" = "total" - "amount_paid"),
	CONSTRAINT "invoices_unpaid_check" CHECK ("status" IN ('open', 'paid') OR "amount_paid" = 0),
	CONSTRAINT "invoices_sent_check" CHECK ("status" = 'draft' OR ("sent_at" IS NOT NULL AND "due_on" IS NOT NULL AND "client_snapshot" IS NOT NULL AND "sender_snapshot" IS NOT NULL AND "public_token_hash" IS NOT NULL AND "public_token_ciphertext" IS NOT NULL AND "total" > 0)),
	CONSTRAINT "invoices_draft_check" CHECK ("status" <> 'draft' OR ("sent_at" IS NULL AND "public_token_hash" IS NULL AND "pdf_file_id" IS NULL)),
	CONSTRAINT "invoices_paid_check" CHECK (("status" = 'paid') = ("paid_at" IS NOT NULL) AND ("status" <> 'paid' OR "amount_due" = 0) AND ("status" <> 'open' OR "amount_due" > 0)),
	CONSTRAINT "invoices_void_check" CHECK (("status" = 'void') = ("voided_at" IS NOT NULL) AND ("status" <> 'void' OR "public_token_revoked_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_line_items_invoice_position_key" ON "invoice_line_items" ("invoice_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_line_items_milestone_key" ON "invoice_line_items" ("invoice_id") WHERE "kind" = 'milestone';--> statement-breakpoint
CREATE INDEX "invoice_line_items_owner_invoice_idx" ON "invoice_line_items" ("owner_id","invoice_id");--> statement-breakpoint
CREATE INDEX "invoices_owner_id_idx" ON "invoices" ("owner_id","id");--> statement-breakpoint
CREATE INDEX "invoices_owner_client_idx" ON "invoices" ("owner_id","client_id","id");--> statement-breakpoint
CREATE INDEX "invoices_owner_project_idx" ON "invoices" ("owner_id","project_id","id");--> statement-breakpoint
CREATE INDEX "invoices_owner_due_idx" ON "invoices" ("owner_id","due_on") WHERE "status" = 'open';--> statement-breakpoint
CREATE INDEX "invoices_pdf_pending_idx" ON "invoices" ("sent_at") WHERE "pdf_file_id" IS NULL AND "status" IN ('open', 'paid');--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_owner_number_key" ON "invoices" ("owner_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_public_token_hash_key" ON "invoices" ("public_token_hash") WHERE "public_token_hash" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "invoice_line_items" ADD CONSTRAINT "invoice_line_items_owner_id_users_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "invoice_line_items" ADD CONSTRAINT "invoice_line_items_invoice_id_invoices_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_owner_id_users_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_client_id_clients_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id");--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id");--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_pdf_file_id_files_id_fkey" FOREIGN KEY ("pdf_file_id") REFERENCES "files"("id");
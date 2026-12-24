CREATE TYPE "milestone_status" AS ENUM('pending', 'completed');--> statement-breakpoint
CREATE TYPE "project_billing_type" AS ENUM('fixed', 'milestone');--> statement-breakpoint
CREATE TYPE "project_milestone_invoice_trigger" AS ENUM('on_completion', 'on_due_date');--> statement-breakpoint
CREATE TYPE "project_status" AS ENUM('active', 'completed', 'archived');--> statement-breakpoint
CREATE TABLE "milestones" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"owner_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"amount" bigint NOT NULL,
	"due_on" date,
	"invoice_trigger" "project_milestone_invoice_trigger" DEFAULT 'on_completion'::"project_milestone_invoice_trigger" NOT NULL,
	"status" "milestone_status" DEFAULT 'pending'::"milestone_status" NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "milestones_position_check" CHECK ("position" BETWEEN 0 AND 99),
	CONSTRAINT "milestones_title_length_check" CHECK (char_length("title") BETWEEN 1 AND 200),
	CONSTRAINT "milestones_description_length_check" CHECK (char_length("description") <= 1000),
	CONSTRAINT "milestones_amount_check" CHECK ("amount" > 0),
	CONSTRAINT "milestones_due_on_check" CHECK ("invoice_trigger" <> 'on_due_date' OR "due_on" IS NOT NULL),
	CONSTRAINT "milestones_completed_check" CHECK (("status" = 'completed') = ("completed_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"owner_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"contract_id" uuid,
	"title" text NOT NULL,
	"description" text,
	"currency" char(3) NOT NULL,
	"billing_type" "project_billing_type" NOT NULL,
	"total_amount" bigint NOT NULL,
	"tax_rate_bps" integer DEFAULT 0 NOT NULL,
	"status" "project_status" DEFAULT 'active'::"project_status" NOT NULL,
	"completed_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "projects_title_length_check" CHECK (char_length("title") BETWEEN 1 AND 200),
	CONSTRAINT "projects_description_length_check" CHECK (char_length("description") <= 5000),
	CONSTRAINT "projects_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "projects_total_amount_check" CHECK ("total_amount" > 0),
	CONSTRAINT "projects_tax_rate_bps_check" CHECK ("tax_rate_bps" BETWEEN 0 AND 10000),
	CONSTRAINT "projects_completed_check" CHECK ("status" = 'archived' OR ("status" = 'completed') = ("completed_at" IS NOT NULL)),
	CONSTRAINT "projects_archived_check" CHECK (("status" = 'archived') = ("archived_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "milestones_project_position_key" ON "milestones" ("project_id","position");--> statement-breakpoint
CREATE INDEX "milestones_owner_project_idx" ON "milestones" ("owner_id","project_id");--> statement-breakpoint
CREATE INDEX "projects_owner_id_idx" ON "projects" ("owner_id","id");--> statement-breakpoint
CREATE INDEX "projects_owner_client_idx" ON "projects" ("owner_id","client_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "projects_contract_id_key" ON "projects" ("contract_id") WHERE "contract_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "milestones" ADD CONSTRAINT "milestones_owner_id_users_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "milestones" ADD CONSTRAINT "milestones_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_owner_id_users_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_client_id_clients_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id");--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_contract_id_contracts_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id");
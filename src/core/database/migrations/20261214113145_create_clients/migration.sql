CREATE TYPE "client_status" AS ENUM('active', 'archived');--> statement-breakpoint
CREATE TABLE "clients" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"owner_id" uuid NOT NULL,
	"status" "client_status" DEFAULT 'active'::"client_status" NOT NULL,
	"company_name" text,
	"first_name" text,
	"last_name" text,
	"display_name" text GENERATED ALWAYS AS (COALESCE("clients"."company_name", "clients"."first_name" || COALESCE(' ' || "clients"."last_name", ''), '')) STORED NOT NULL,
	"email" citext,
	"phone" text,
	"address_line1" text,
	"address_line2" text,
	"city" text,
	"region" text,
	"postal_code" text,
	"country" char(2),
	"tax_id" text,
	"notes" text,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "clients_name_required_check" CHECK ("company_name" IS NOT NULL OR "first_name" IS NOT NULL),
	CONSTRAINT "clients_company_name_length_check" CHECK (char_length("company_name") BETWEEN 1 AND 200),
	CONSTRAINT "clients_first_name_length_check" CHECK (char_length("first_name") BETWEEN 1 AND 100),
	CONSTRAINT "clients_last_name_length_check" CHECK (char_length("last_name") <= 100),
	CONSTRAINT "clients_email_length_check" CHECK (char_length("email") <= 254),
	CONSTRAINT "clients_phone_length_check" CHECK (char_length("phone") <= 40),
	CONSTRAINT "clients_address_line1_length_check" CHECK (char_length("address_line1") <= 200),
	CONSTRAINT "clients_address_line2_length_check" CHECK (char_length("address_line2") <= 200),
	CONSTRAINT "clients_city_length_check" CHECK (char_length("city") <= 100),
	CONSTRAINT "clients_region_length_check" CHECK (char_length("region") <= 100),
	CONSTRAINT "clients_postal_code_length_check" CHECK (char_length("postal_code") <= 20),
	CONSTRAINT "clients_tax_id_length_check" CHECK (char_length("tax_id") <= 50),
	CONSTRAINT "clients_notes_length_check" CHECK (char_length("notes") <= 5000),
	CONSTRAINT "clients_country_check" CHECK ("country" ~ '^[A-Z]{2}$'),
	CONSTRAINT "clients_archived_check" CHECK (("status" = 'archived') = ("archived_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX "clients_owner_id_idx" ON "clients" ("owner_id","id");--> statement-breakpoint
CREATE INDEX "clients_owner_display_name_idx" ON "clients" ("owner_id",lower("display_name"),"id");--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_owner_id_users_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE;
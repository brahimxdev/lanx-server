CREATE TYPE "payment_checkout_status" AS ENUM('creating', 'open', 'completed', 'expired', 'cancelled', 'failed');--> statement-breakpoint
CREATE TYPE "payment_dispute_status" AS ENUM('needs_response', 'under_review', 'won', 'lost', 'closed', 'prevented');--> statement-breakpoint
CREATE TYPE "payment_entity_type" AS ENUM('individual', 'company');--> statement-breakpoint
CREATE TYPE "payment_refund_status" AS ENUM('processing', 'succeeded', 'failed');--> statement-breakpoint
CREATE TABLE "payment_accounts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"owner_id" uuid NOT NULL,
	"provider_account_id" text,
	"country" char(2) NOT NULL,
	"entity_type" "payment_entity_type" NOT NULL,
	"capabilities" jsonb DEFAULT '{}' NOT NULL,
	"requirements_due" boolean DEFAULT false NOT NULL,
	"collection_ready_at" timestamp with time zone,
	"synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_accounts_provider_account_id_length_check" CHECK (char_length("provider_account_id") <= 100),
	CONSTRAINT "payment_accounts_country_check" CHECK ("country" ~ '^[A-Z]{2}$')
);
--> statement-breakpoint
CREATE TABLE "payment_checkouts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"owner_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"payment_account_id" uuid NOT NULL,
	"attempt" integer NOT NULL,
	"reference" text NOT NULL,
	"provider_checkout_id" text,
	"status" "payment_checkout_status" DEFAULT 'creating'::"payment_checkout_status" NOT NULL,
	"amount" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"platform_fee" bigint DEFAULT 0 NOT NULL,
	"url" text,
	"expires_at" timestamp with time zone,
	"next_check_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_checkouts_reference_length_check" CHECK (char_length("reference") <= 128),
	CONSTRAINT "payment_checkouts_provider_checkout_id_length_check" CHECK (char_length("provider_checkout_id") <= 100),
	CONSTRAINT "payment_checkouts_url_length_check" CHECK (char_length("url") <= 2048),
	CONSTRAINT "payment_checkouts_attempt_check" CHECK ("attempt" > 0),
	CONSTRAINT "payment_checkouts_amount_check" CHECK ("amount" > 0),
	CONSTRAINT "payment_checkouts_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "payment_checkouts_platform_fee_check" CHECK ("platform_fee" >= 0 AND "platform_fee" < "amount"),
	CONSTRAINT "payment_checkouts_opened_check" CHECK ("status" IN ('creating', 'failed') OR ("provider_checkout_id" IS NOT NULL AND "url" IS NOT NULL AND "expires_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "payment_disputes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"owner_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"provider_dispute_id" text NOT NULL,
	"status" "payment_dispute_status" NOT NULL,
	"amount" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"reason" text,
	"response_deadline_at" timestamp with time zone,
	"provider_updated_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_disputes_provider_dispute_id_length_check" CHECK (char_length("provider_dispute_id") <= 100),
	CONSTRAINT "payment_disputes_reason_length_check" CHECK (char_length("reason") <= 200),
	CONSTRAINT "payment_disputes_amount_check" CHECK ("amount" > 0),
	CONSTRAINT "payment_disputes_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
CREATE TABLE "payment_refunds" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"owner_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"provider_refund_id" text NOT NULL,
	"status" "payment_refund_status" NOT NULL,
	"amount" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_refunds_provider_refund_id_length_check" CHECK (char_length("provider_refund_id") <= 100),
	CONSTRAINT "payment_refunds_amount_check" CHECK ("amount" > 0),
	CONSTRAINT "payment_refunds_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "provider_charge_id" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "checkout_id" uuid;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "refunded_amount" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "lost_amount" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "provider_updated_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_accounts_owner_id_key" ON "payment_accounts" ("owner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_accounts_provider_account_id_key" ON "payment_accounts" ("provider_account_id") WHERE "provider_account_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "payment_checkouts_owner_invoice_idx" ON "payment_checkouts" ("owner_id","invoice_id","id");--> statement-breakpoint
CREATE INDEX "payment_checkouts_next_check_at_idx" ON "payment_checkouts" ("next_check_at") WHERE "next_check_at" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_checkouts_invoice_attempt_key" ON "payment_checkouts" ("invoice_id","attempt");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_checkouts_reference_key" ON "payment_checkouts" ("reference");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_checkouts_provider_checkout_id_key" ON "payment_checkouts" ("provider_checkout_id") WHERE "provider_checkout_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "payment_disputes_owner_payment_idx" ON "payment_disputes" ("owner_id","payment_id");--> statement-breakpoint
CREATE INDEX "payment_disputes_open_idx" ON "payment_disputes" ("status") WHERE "status" IN ('needs_response', 'under_review');--> statement-breakpoint
CREATE UNIQUE INDEX "payment_disputes_provider_dispute_id_key" ON "payment_disputes" ("provider_dispute_id");--> statement-breakpoint
CREATE INDEX "payment_refunds_owner_payment_idx" ON "payment_refunds" ("owner_id","payment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_refunds_provider_refund_id_key" ON "payment_refunds" ("provider_refund_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_provider_charge_id_key" ON "payments" ("provider_charge_id") WHERE "provider_charge_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_accounts" ADD CONSTRAINT "payment_accounts_owner_id_users_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "payment_checkouts" ADD CONSTRAINT "payment_checkouts_owner_id_users_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "payment_checkouts" ADD CONSTRAINT "payment_checkouts_invoice_id_invoices_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id");--> statement-breakpoint
ALTER TABLE "payment_checkouts" ADD CONSTRAINT "payment_checkouts_payment_account_id_payment_accounts_id_fkey" FOREIGN KEY ("payment_account_id") REFERENCES "payment_accounts"("id");--> statement-breakpoint
ALTER TABLE "payment_disputes" ADD CONSTRAINT "payment_disputes_owner_id_users_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "payment_disputes" ADD CONSTRAINT "payment_disputes_payment_id_payments_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "payment_refunds" ADD CONSTRAINT "payment_refunds_owner_id_users_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "payment_refunds" ADD CONSTRAINT "payment_refunds_payment_id_payments_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_checkout_id_payment_checkouts_id_fkey" FOREIGN KEY ("checkout_id") REFERENCES "payment_checkouts"("id");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_provider_charge_id_length_check" CHECK (char_length("provider_charge_id") <= 100);--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_provider_check" CHECK (("provider" = 'manual') = ("provider_charge_id" IS NULL) AND ("provider" = 'manual') = ("checkout_id" IS NULL));--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_returned_check" CHECK ("refunded_amount" >= 0 AND "lost_amount" >= 0 AND "refunded_amount" + "lost_amount" <= "amount");
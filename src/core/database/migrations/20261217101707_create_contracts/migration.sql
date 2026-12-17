CREATE TYPE "contract_billing_type" AS ENUM('fixed', 'milestone');--> statement-breakpoint
CREATE TYPE "contract_signer_party" AS ENUM('owner', 'client');--> statement-breakpoint
CREATE TYPE "contract_status" AS ENUM('draft', 'sent', 'signed', 'void');--> statement-breakpoint
CREATE TABLE "contract_signatures" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"owner_id" uuid NOT NULL,
	"contract_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"party" "contract_signer_party" NOT NULL,
	"signer_name" text NOT NULL,
	"signer_email" text NOT NULL,
	"signed_at" timestamp with time zone NOT NULL,
	"ip" inet,
	"user_agent" text,
	"consent_version" text NOT NULL,
	"content_hash" char(64) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contract_signatures_revision_check" CHECK ("revision" > 0),
	CONSTRAINT "contract_signatures_signer_name_length_check" CHECK (char_length("signer_name") BETWEEN 1 AND 200),
	CONSTRAINT "contract_signatures_signer_email_length_check" CHECK (char_length("signer_email") <= 320),
	CONSTRAINT "contract_signatures_user_agent_length_check" CHECK (char_length("user_agent") <= 512),
	CONSTRAINT "contract_signatures_consent_version_length_check" CHECK (char_length("consent_version") <= 32),
	CONSTRAINT "contract_signatures_content_hash_check" CHECK ("content_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "contracts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"owner_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"proposal_id" uuid,
	"number" text NOT NULL,
	"status" "contract_status" DEFAULT 'draft'::"contract_status" NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"title" text NOT NULL,
	"scope" text,
	"terms" text,
	"currency" char(3) NOT NULL,
	"billing_type" "contract_billing_type" DEFAULT 'fixed'::"contract_billing_type" NOT NULL,
	"total_amount" bigint DEFAULT 0 NOT NULL,
	"tax_rate_bps" integer DEFAULT 0 NOT NULL,
	"milestone_schedule" jsonb DEFAULT '[]' NOT NULL,
	"client_snapshot" jsonb,
	"sender_snapshot" jsonb,
	"content_hash" char(64),
	"public_token_hash" text,
	"public_token_ciphertext" text,
	"public_token_revoked_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"viewed_at" timestamp with time zone,
	"signed_at" timestamp with time zone,
	"voided_at" timestamp with time zone,
	"void_reason" text,
	"signed_pdf_file_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contracts_number_length_check" CHECK (char_length("number") <= 20),
	CONSTRAINT "contracts_title_length_check" CHECK (char_length("title") BETWEEN 1 AND 200),
	CONSTRAINT "contracts_scope_length_check" CHECK (char_length("scope") <= 120000),
	CONSTRAINT "contracts_terms_length_check" CHECK (char_length("terms") <= 10000),
	CONSTRAINT "contracts_void_reason_length_check" CHECK (char_length("void_reason") <= 1000),
	CONSTRAINT "contracts_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "contracts_tax_rate_bps_check" CHECK ("tax_rate_bps" BETWEEN 0 AND 10000),
	CONSTRAINT "contracts_revision_check" CHECK ("revision" >= 0),
	CONSTRAINT "contracts_total_amount_check" CHECK ("total_amount" >= 0),
	CONSTRAINT "contracts_public_token_hash_check" CHECK ("public_token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "contracts_content_hash_check" CHECK ("content_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "contracts_sent_check" CHECK ("status" IN ('draft', 'void') OR ("sent_at" IS NOT NULL AND "client_snapshot" IS NOT NULL AND "sender_snapshot" IS NOT NULL AND "content_hash" IS NOT NULL AND "public_token_hash" IS NOT NULL AND "public_token_ciphertext" IS NOT NULL AND "public_token_revoked_at" IS NULL AND "revision" > 0)),
	CONSTRAINT "contracts_draft_check" CHECK ("status" <> 'draft' OR "content_hash" IS NULL),
	CONSTRAINT "contracts_signed_check" CHECK (("status" = 'signed') = ("signed_at" IS NOT NULL)),
	CONSTRAINT "contracts_void_check" CHECK (("status" = 'void') = ("voided_at" IS NOT NULL)),
	CONSTRAINT "contracts_pdf_check" CHECK ("signed_pdf_file_id" IS NULL OR "status" = 'signed')
);
--> statement-breakpoint
CREATE UNIQUE INDEX "contract_signatures_contract_revision_party_key" ON "contract_signatures" ("contract_id","revision","party");--> statement-breakpoint
CREATE INDEX "contract_signatures_owner_contract_idx" ON "contract_signatures" ("owner_id","contract_id");--> statement-breakpoint
CREATE INDEX "contracts_owner_id_idx" ON "contracts" ("owner_id","id");--> statement-breakpoint
CREATE INDEX "contracts_owner_client_idx" ON "contracts" ("owner_id","client_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "contracts_owner_number_key" ON "contracts" ("owner_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "contracts_public_token_hash_key" ON "contracts" ("public_token_hash") WHERE "public_token_hash" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "contracts_proposal_id_key" ON "contracts" ("proposal_id") WHERE "proposal_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "contracts_pdf_pending_idx" ON "contracts" ("signed_at") WHERE "status" = 'signed' AND "signed_pdf_file_id" IS NULL;--> statement-breakpoint
ALTER TABLE "contract_signatures" ADD CONSTRAINT "contract_signatures_owner_id_users_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "contract_signatures" ADD CONSTRAINT "contract_signatures_contract_id_contracts_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_owner_id_users_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_client_id_clients_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id");--> statement-breakpoint
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_proposal_id_proposals_id_fkey" FOREIGN KEY ("proposal_id") REFERENCES "proposals"("id");--> statement-breakpoint
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_signed_pdf_file_id_files_id_fkey" FOREIGN KEY ("signed_pdf_file_id") REFERENCES "files"("id");
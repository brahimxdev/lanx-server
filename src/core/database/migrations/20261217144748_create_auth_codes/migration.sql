CREATE TABLE "auth_codes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"user_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"code_hash" text NOT NULL,
	"token_ciphertext" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "auth_codes_purpose_check" CHECK ("purpose" IN ('password-reset', 'email-verification'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "auth_codes_user_id_purpose_key" ON "auth_codes" ("user_id","purpose");--> statement-breakpoint
CREATE INDEX "auth_codes_expires_at_idx" ON "auth_codes" ("expires_at");--> statement-breakpoint
ALTER TABLE "auth_codes" ADD CONSTRAINT "auth_codes_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;
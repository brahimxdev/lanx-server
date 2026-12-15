CREATE TABLE "user_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"user_id" uuid NOT NULL,
	"device_id_hash" text NOT NULL,
	"sign_in_method" text NOT NULL,
	"user_agent" text,
	"device_label" text,
	"ip" text,
	"created_at" timestamp with time zone NOT NULL,
	"last_signed_in_at" timestamp with time zone NOT NULL,
	"last_active_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_reason" text,
	CONSTRAINT "user_sessions_sign_in_method_check" CHECK ("sign_in_method" IN ('password', 'oidc')),
	CONSTRAINT "user_sessions_revoked_reason_check" CHECK ("revoked_reason" IN ('sign-out', 'revoked-by-user', 'sign-out-everywhere', 'password-changed', 'token-reuse'))
);
--> statement-breakpoint
CREATE INDEX "refresh_tokens_session_id_idx" ON "refresh_tokens" (("claims"->>'sid'));--> statement-breakpoint
CREATE UNIQUE INDEX "user_sessions_active_device_uq" ON "user_sessions" ("user_id","device_id_hash") WHERE "revoked_at" is null;--> statement-breakpoint
CREATE INDEX "user_sessions_active_user_id_idx" ON "user_sessions" ("user_id") WHERE "revoked_at" is null;--> statement-breakpoint
CREATE INDEX "user_sessions_expires_at_idx" ON "user_sessions" ("expires_at");--> statement-breakpoint
ALTER TABLE "user_sessions" ADD CONSTRAINT "user_sessions_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;
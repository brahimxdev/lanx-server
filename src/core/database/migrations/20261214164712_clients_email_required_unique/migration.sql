ALTER TABLE "clients" ALTER COLUMN "email" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "clients_owner_email_key" ON "clients" ("owner_id","email") WHERE "archived_at" IS NULL;
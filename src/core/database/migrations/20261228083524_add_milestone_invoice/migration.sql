ALTER TABLE "milestones" ADD COLUMN "invoice_id" uuid;--> statement-breakpoint
ALTER TABLE "milestones" ADD COLUMN "auto_invoice_handled_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "milestones_invoice_id_key" ON "milestones" ("invoice_id") WHERE "invoice_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "milestones_auto_invoice_idx" ON "milestones" ("id") WHERE "invoice_id" IS NULL AND "auto_invoice_handled_at" IS NULL;--> statement-breakpoint
ALTER TABLE "milestones" ADD CONSTRAINT "milestones_invoice_id_invoices_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id");
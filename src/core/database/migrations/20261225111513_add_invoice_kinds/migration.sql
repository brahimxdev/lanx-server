ALTER TYPE "document_kind" ADD VALUE 'invoice';--> statement-breakpoint
ALTER TYPE "activity_subject_type" ADD VALUE 'invoice';--> statement-breakpoint
ALTER TABLE "business_profiles" ADD COLUMN "payment_terms_days" smallint DEFAULT 14 NOT NULL;--> statement-breakpoint
ALTER TABLE "business_profiles" ADD CONSTRAINT "business_profiles_payment_terms_days_check" CHECK ("payment_terms_days" BETWEEN 0 AND 365);
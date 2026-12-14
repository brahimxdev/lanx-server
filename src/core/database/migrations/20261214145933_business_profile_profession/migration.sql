ALTER TABLE "business_profiles" ADD COLUMN "profession" text;--> statement-breakpoint
ALTER TABLE "business_profiles" ADD COLUMN "profession_other" text;--> statement-breakpoint
ALTER TABLE "business_profiles" ADD CONSTRAINT "business_profiles_profession_length_check" CHECK (char_length("profession") <= 50);--> statement-breakpoint
ALTER TABLE "business_profiles" ADD CONSTRAINT "business_profiles_profession_check" CHECK ("profession" ~ '^[a-z][a-z0-9_]*$');--> statement-breakpoint
ALTER TABLE "business_profiles" ADD CONSTRAINT "business_profiles_profession_other_length_check" CHECK (char_length("profession_other") <= 100);--> statement-breakpoint
ALTER TABLE "business_profiles" ADD CONSTRAINT "business_profiles_profession_other_check" CHECK ("profession_other" IS NULL OR "profession" IS NOT DISTINCT FROM 'other');
CREATE EXTENSION IF NOT EXISTS citext;
--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "email" SET DATA TYPE citext USING "email"::citext;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "password_hash" text;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "email_verified_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "avatar_file_id" uuid;
--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "avatar_key";
--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_email_length_check" CHECK (char_length("email") <= 254);
--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_first_name_length_check" CHECK (char_length("first_name") BETWEEN 1 AND 100);
--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_last_name_length_check" CHECK (char_length("last_name") <= 100);
--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_timezone_length_check" CHECK (char_length("timezone") <= 64);
--> statement-breakpoint
CREATE TYPE "auth_provider" AS ENUM('google', 'github');
--> statement-breakpoint
CREATE TABLE "business_profiles" (
	"owner_id" uuid PRIMARY KEY,
	"business_name" text,
	"legal_name" text,
	"tax_id" text,
	"address_line1" text,
	"address_line2" text,
	"city" text,
	"region" text,
	"postal_code" text,
	"country" char(2),
	"phone" text,
	"website" text,
	"logo_file_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "business_profiles_business_name_length_check" CHECK (char_length("business_name") <= 200),
	CONSTRAINT "business_profiles_legal_name_length_check" CHECK (char_length("legal_name") <= 200),
	CONSTRAINT "business_profiles_tax_id_length_check" CHECK (char_length("tax_id") <= 50),
	CONSTRAINT "business_profiles_address_line1_length_check" CHECK (char_length("address_line1") <= 200),
	CONSTRAINT "business_profiles_address_line2_length_check" CHECK (char_length("address_line2") <= 200),
	CONSTRAINT "business_profiles_city_length_check" CHECK (char_length("city") <= 100),
	CONSTRAINT "business_profiles_region_length_check" CHECK (char_length("region") <= 100),
	CONSTRAINT "business_profiles_postal_code_length_check" CHECK (char_length("postal_code") <= 20),
	CONSTRAINT "business_profiles_phone_length_check" CHECK (char_length("phone") <= 40),
	CONSTRAINT "business_profiles_website_length_check" CHECK (char_length("website") <= 200),
	CONSTRAINT "business_profiles_country_check" CHECK ("country" ~ '^[A-Z]{2}$')
);
--> statement-breakpoint
CREATE TABLE "user_identities" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"user_id" uuid NOT NULL,
	"provider" "auth_provider" NOT NULL,
	"subject" text NOT NULL,
	"email" citext,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_identities_subject_length_check" CHECK (char_length("subject") <= 255)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "user_identities_provider_subject_key" ON "user_identities" ("provider","subject");
--> statement-breakpoint
CREATE UNIQUE INDEX "user_identities_user_provider_key" ON "user_identities" ("user_id","provider");
--> statement-breakpoint
CREATE INDEX "user_identities_user_id_idx" ON "user_identities" ("user_id");
--> statement-breakpoint
ALTER TABLE "business_profiles" ADD CONSTRAINT "business_profiles_owner_id_users_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "user_identities" ADD CONSTRAINT "user_identities_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;

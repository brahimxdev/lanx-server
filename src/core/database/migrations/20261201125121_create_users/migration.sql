CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"email" text NOT NULL CONSTRAINT "users_email_key" UNIQUE,
	"first_name" text NOT NULL,
	"last_name" text,
	"timezone" text DEFAULT 'UTC' NOT NULL,
	"avatar_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

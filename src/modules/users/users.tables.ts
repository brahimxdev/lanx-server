import { sql } from "drizzle-orm";
import {
  char,
  check,
  index,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { citext, maxLength } from "@/core/database/column-types.js";
import { AUTH_PROVIDERS } from "./domain/identity.js";
import { DEFAULT_PAYMENT_TERMS_DAYS, MAX_PAYMENT_TERMS_DAYS } from "./domain/payment-terms.js";

export const authProviderEnum = pgEnum("auth_provider", AUTH_PROVIDERS);

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

const createdAt = () => timestamptz("created_at").notNull().defaultNow();
const updatedAt = () =>
  timestamptz("updated_at")
    .notNull()
    .defaultNow()
    .$onUpdate(() => sql`now()`);

export const users = pgTable(
  "users",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    email: citext("email").notNull().unique("users_email_key"),
    firstName: text("first_name").notNull(),
    lastName: text("last_name"),
    timezone: text("timezone").notNull().default("UTC"),
    passwordHash: text("password_hash"),
    emailVerifiedAt: timestamptz("email_verified_at"),
    avatarFileId: uuid("avatar_file_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("users_email_length_check", sql`char_length(${t.email}) <= 254`),
    check("users_first_name_length_check", sql`char_length(${t.firstName}) BETWEEN 1 AND 100`),
    maxLength("users", "last_name", t.lastName, 100),
    check("users_timezone_length_check", sql`char_length(${t.timezone}) <= 64`),
  ],
);

export type UserRow = typeof users.$inferSelect;
export type NewUserRow = typeof users.$inferInsert;

export const businessProfiles = pgTable(
  "business_profiles",
  {
    ownerId: uuid("owner_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    businessName: text("business_name"),
    legalName: text("legal_name"),
    taxId: text("tax_id"),
    addressLine1: text("address_line1"),
    addressLine2: text("address_line2"),
    city: text("city"),
    region: text("region"),
    postalCode: text("postal_code"),
    country: char("country", { length: 2 }),
    phone: text("phone"),
    website: text("website"),
    // Plain text so a new profession needs no migration.
    profession: text("profession"),
    professionOther: text("profession_other"),
    paymentTermsDays: smallint("payment_terms_days").notNull().default(DEFAULT_PAYMENT_TERMS_DAYS),
    logoFileId: uuid("logo_file_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    maxLength("business_profiles", "business_name", t.businessName, 200),
    maxLength("business_profiles", "legal_name", t.legalName, 200),
    maxLength("business_profiles", "tax_id", t.taxId, 50),
    maxLength("business_profiles", "address_line1", t.addressLine1, 200),
    maxLength("business_profiles", "address_line2", t.addressLine2, 200),
    maxLength("business_profiles", "city", t.city, 100),
    maxLength("business_profiles", "region", t.region, 100),
    maxLength("business_profiles", "postal_code", t.postalCode, 20),
    maxLength("business_profiles", "phone", t.phone, 40),
    maxLength("business_profiles", "website", t.website, 200),
    check("business_profiles_country_check", sql`${t.country} ~ '^[A-Z]{2}$'`),
    maxLength("business_profiles", "profession", t.profession, 50),
    check("business_profiles_profession_check", sql`${t.profession} ~ '^[a-z][a-z0-9_]*$'`),
    maxLength("business_profiles", "profession_other", t.professionOther, 100),
    check(
      "business_profiles_profession_other_check",
      sql`${t.professionOther} IS NULL OR ${t.profession} IS NOT DISTINCT FROM 'other'`,
    ),
    check(
      "business_profiles_payment_terms_days_check",
      sql`${t.paymentTermsDays} BETWEEN 0 AND ${sql.raw(String(MAX_PAYMENT_TERMS_DAYS))}`,
    ),
  ],
);

export type BusinessProfileRow = typeof businessProfiles.$inferSelect;
export type NewBusinessProfileRow = typeof businessProfiles.$inferInsert;

export const userIdentities = pgTable(
  "user_identities",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: authProviderEnum("provider").notNull(),
    subject: text("subject").notNull(),
    email: citext("email"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("user_identities_provider_subject_key").on(t.provider, t.subject),
    uniqueIndex("user_identities_user_provider_key").on(t.userId, t.provider),
    index("user_identities_user_id_idx").on(t.userId),
    maxLength("user_identities", "subject", t.subject, 255),
  ],
);

export type UserIdentityRow = typeof userIdentities.$inferSelect;
export type NewUserIdentityRow = typeof userIdentities.$inferInsert;

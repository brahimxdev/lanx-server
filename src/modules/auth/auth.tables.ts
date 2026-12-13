import type { EmailTokenPurpose, MfaState } from "@nestjs/authentication";
import { sql } from "drizzle-orm";
import { boolean, check, index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { citext } from "@/core/database/column-types.js";
import { users } from "@/modules/users/users.tables.js";

/** The package's email token purposes, kept as it spells them. */
export const EMAIL_TOKEN_PURPOSES = [
  "password-reset",
  "email-verification",
] as const satisfies readonly EmailTokenPurpose[];

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

const userId = () =>
  uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" });

/** Signed-in sessions. In v1 they only live between the OIDC callback and the token exchange. */
export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: userId(),
    createdAt: timestamptz("created_at").notNull(),
    expiresAt: timestamptz("expires_at").notNull(),
    lastActiveAt: timestamptz("last_active_at").notNull(),
    mfa: text("mfa").$type<MfaState>(),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
  },
  (t) => [
    index("sessions_user_id_idx").on(t.userId),
    index("sessions_expires_at_idx").on(t.expiresAt),
  ],
);

export const refreshTokens = pgTable(
  "refresh_tokens",
  {
    id: text("id").primaryKey(),
    familyId: text("family_id").notNull(),
    userId: userId(),
    createdAt: timestamptz("created_at").notNull(),
    expiresAt: timestamptz("expires_at").notNull(),
    familyExpiresAt: timestamptz("family_expires_at").notNull(),
    usedAt: timestamptz("used_at"),
    revoked: boolean("revoked").notNull().default(false),
    claims: jsonb("claims").$type<Record<string, unknown>>(),
  },
  (t) => [
    index("refresh_tokens_family_id_idx").on(t.familyId),
    index("refresh_tokens_user_id_idx").on(t.userId),
    index("refresh_tokens_family_expires_at_idx").on(t.familyExpiresAt),
  ],
);

/** OIDC logins in progress, keyed by `state`. `link_user_id` is not a FK: the package owns it. */
export const oidcLogins = pgTable(
  "oidc_logins",
  {
    state: text("state").primaryKey(),
    provider: text("provider").notNull(),
    codeVerifier: text("code_verifier").notNull(),
    nonce: text("nonce"),
    redirectTo: text("redirect_to"),
    linkUserId: text("link_user_id"),
    linkSessionId: text("link_session_id"),
    createdAt: timestamptz("created_at").notNull(),
    expiresAt: timestamptz("expires_at").notNull(),
  },
  (t) => [index("oidc_logins_expires_at_idx").on(t.expiresAt)],
);

export const emailTokens = pgTable(
  "email_tokens",
  {
    id: text("id").primaryKey(),
    purpose: text("purpose").$type<EmailTokenPurpose>().notNull(),
    userId: userId(),
    email: citext("email").notNull(),
    fingerprint: text("fingerprint"),
    createdAt: timestamptz("created_at").notNull(),
    expiresAt: timestamptz("expires_at").notNull(),
  },
  (t) => [
    index("email_tokens_user_id_purpose_idx").on(t.userId, t.purpose),
    index("email_tokens_expires_at_idx").on(t.expiresAt),
    check(
      "email_tokens_purpose_check",
      sql`${t.purpose} IN (${sql.raw(EMAIL_TOKEN_PURPOSES.map((p) => `'${p}'`).join(", "))})`,
    ),
  ],
);

export type SessionRow = typeof sessions.$inferSelect;
export type RefreshTokenRow = typeof refreshTokens.$inferSelect;
export type OidcLoginRow = typeof oidcLogins.$inferSelect;
export type EmailTokenRow = typeof emailTokens.$inferSelect;

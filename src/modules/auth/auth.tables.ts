import type { EmailTokenPurpose, MfaState } from "@nestjs/authentication";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { citext } from "@/core/database/column-types.js";
import { users } from "@/modules/users/users.tables.js";

// Spelled as the package spells them.
export const EMAIL_TOKEN_PURPOSES = [
  "password-reset",
  "email-verification",
] as const satisfies readonly EmailTokenPurpose[];

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

const userId = () =>
  uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" });

// In v1 sessions only live between the OIDC callback and the token exchange.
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
    index("refresh_tokens_session_id_idx").on(sql`(${t.claims}->>'sid')`),
  ],
);

export const SIGN_IN_METHODS = ["password", "oidc"] as const;
export type SignInMethod = (typeof SIGN_IN_METHODS)[number];

export const SESSION_REVOKE_REASONS = [
  "sign-out",
  "revoked-by-user",
  "sign-out-everywhere",
  "password-changed",
  "token-reuse",
] as const;
export type SessionRevokeReason = (typeof SESSION_REVOKE_REASONS)[number];

export const userSessions = pgTable(
  "user_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: userId(),
    deviceIdHash: text("device_id_hash").notNull(),
    signInMethod: text("sign_in_method").$type<SignInMethod>().notNull(),
    userAgent: text("user_agent"),
    deviceLabel: text("device_label"),
    ip: text("ip"),
    createdAt: timestamptz("created_at").notNull(),
    lastSignedInAt: timestamptz("last_signed_in_at").notNull(),
    lastActiveAt: timestamptz("last_active_at").notNull(),
    expiresAt: timestamptz("expires_at").notNull(),
    revokedAt: timestamptz("revoked_at"),
    revokedReason: text("revoked_reason").$type<SessionRevokeReason>(),
  },
  (t) => [
    uniqueIndex("user_sessions_active_device_uq")
      .on(t.userId, t.deviceIdHash)
      .where(sql`${t.revokedAt} is null`),
    index("user_sessions_active_user_id_idx")
      .on(t.userId)
      .where(sql`${t.revokedAt} is null`),
    index("user_sessions_expires_at_idx").on(t.expiresAt),
    check(
      "user_sessions_sign_in_method_check",
      sql`${t.signInMethod} IN (${sql.raw(SIGN_IN_METHODS.map((m) => `'${m}'`).join(", "))})`,
    ),
    check(
      "user_sessions_revoked_reason_check",
      sql`${t.revokedReason} IN (${sql.raw(SESSION_REVOKE_REASONS.map((r) => `'${r}'`).join(", "))})`,
    ),
  ],
);

// link_user_id is not a FK: the package owns it.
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

export const authCodes = pgTable(
  "auth_codes",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    userId: userId(),
    purpose: text("purpose").$type<EmailTokenPurpose>().notNull(),
    codeHash: text("code_hash").notNull(),
    tokenCiphertext: text("token_ciphertext").notNull(),
    attempts: integer("attempts").notNull().default(0),
    createdAt: timestamptz("created_at").notNull(),
    expiresAt: timestamptz("expires_at").notNull(),
  },
  (t) => [
    uniqueIndex("auth_codes_user_id_purpose_key").on(t.userId, t.purpose),
    index("auth_codes_expires_at_idx").on(t.expiresAt),
    check(
      "auth_codes_purpose_check",
      sql`${t.purpose} IN (${sql.raw(EMAIL_TOKEN_PURPOSES.map((p) => `'${p}'`).join(", "))})`,
    ),
  ],
);

export type SessionRow = typeof sessions.$inferSelect;
export type RefreshTokenRow = typeof refreshTokens.$inferSelect;
export type OidcLoginRow = typeof oidcLogins.$inferSelect;
export type EmailTokenRow = typeof emailTokens.$inferSelect;
export type AuthCodeRow = typeof authCodes.$inferSelect;
export type UserSessionRow = typeof userSessions.$inferSelect;

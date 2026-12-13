import { Injectable, Optional } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import {
  AuthenticationStorage,
  type EmailTokenPurpose,
  type EmailTokenRecord,
  type EmailTokenStore,
  type OidcStateStore,
  type OidcTransaction,
  type RefreshTokenRecord,
  type RefreshTokenStore,
  type SessionRecord,
  type SessionStore,
} from "@nestjs/authentication";
import { and, desc, eq, inArray, isNull, lt, lte, type SQL, sql } from "drizzle-orm";
import type { Database } from "@/core/database/database.types.js";
import {
  type EmailTokenRow,
  emailTokens,
  type OidcLoginRow,
  oidcLogins,
  type RefreshTokenRow,
  refreshTokens,
  type SessionRow,
  sessions,
} from "./auth.tables.js";

/** `null` columns come back absent: the package's records never carry `null`. */
const optional = <K extends string, V>(key: K, value: V | null): { [P in K]?: V } =>
  (value === null ? {} : { [key]: value }) as { [P in K]?: V };

export const toSessionRecord = (row: SessionRow): SessionRecord => ({
  id: row.id,
  userId: row.userId,
  createdAt: row.createdAt,
  expiresAt: row.expiresAt,
  lastActiveAt: row.lastActiveAt,
  ...optional("mfa", row.mfa),
  ...optional("metadata", row.metadata),
});

export const fromSessionRecord = (record: SessionRecord): SessionRow => ({
  id: record.id,
  userId: record.userId,
  createdAt: record.createdAt,
  expiresAt: record.expiresAt,
  lastActiveAt: record.lastActiveAt,
  mfa: record.mfa ?? null,
  metadata: record.metadata ?? null,
});

export const toRefreshTokenRecord = (row: RefreshTokenRow): RefreshTokenRecord => ({
  id: row.id,
  familyId: row.familyId,
  userId: row.userId,
  createdAt: row.createdAt,
  expiresAt: row.expiresAt,
  familyExpiresAt: row.familyExpiresAt,
  ...optional("usedAt", row.usedAt),
  ...optional("claims", row.claims),
});

export const toOidcTransaction = (row: OidcLoginRow): OidcTransaction => ({
  state: row.state,
  provider: row.provider,
  codeVerifier: row.codeVerifier,
  createdAt: row.createdAt,
  expiresAt: row.expiresAt,
  ...optional("nonce", row.nonce),
  ...optional("redirectTo", row.redirectTo),
  ...(row.linkUserId !== null &&
    row.linkSessionId !== null && {
      link: { userId: row.linkUserId, sessionId: row.linkSessionId },
    }),
});

export const fromOidcTransaction = (transaction: OidcTransaction): OidcLoginRow => ({
  state: transaction.state,
  provider: transaction.provider,
  codeVerifier: transaction.codeVerifier,
  nonce: transaction.nonce ?? null,
  redirectTo: transaction.redirectTo ?? null,
  linkUserId: transaction.link?.userId ?? null,
  linkSessionId: transaction.link?.sessionId ?? null,
  createdAt: transaction.createdAt,
  expiresAt: transaction.expiresAt,
});

export const toEmailTokenRecord = (row: EmailTokenRow): EmailTokenRecord => ({
  id: row.id,
  purpose: row.purpose,
  userId: row.userId,
  email: row.email,
  createdAt: row.createdAt,
  expiresAt: row.expiresAt,
  ...optional("fingerprint", row.fingerprint),
});

export const fromEmailTokenRecord = (record: EmailTokenRecord): EmailTokenRow => ({
  id: record.id,
  purpose: record.purpose,
  userId: record.userId,
  email: record.email,
  fingerprint: record.fingerprint ?? null,
  createdAt: record.createdAt,
  expiresAt: record.expiresAt,
});

/**
 * The state `@nestjs/authentication` keeps: sessions, refresh tokens, OIDC logins and email
 * tokens. It is the repository for that state, so it holds its own queries. Every write the
 * package races is one conditional statement: an `UPDATE`/`DELETE` that counts its rows, or
 * `DELETE … RETURNING` for a consume. Multi-row refresh-token writes lock in `id` order so two of
 * them can't deadlock. Times come from the records (the package's clock), never from here.
 */
@Injectable()
export class DrizzleAuthenticationStore
  implements SessionStore, RefreshTokenStore, OidcStateStore, EmailTokenStore
{
  /** Most pending OIDC logins and email tokens kept, per table: anyone can create them. */
  protected readonly maxPending: number = 100_000;

  constructor(
    @InjectDrizzle() private readonly db: Database,
    @Optional() storage?: AuthenticationStorage,
  ) {
    storage?.registerSource({
      sessions: this,
      refreshTokens: this,
      oidcStates: this,
      emailTokens: this,
    });
  }

  // ---------------------------------------------------------------- sessions

  async getSession(id: string): Promise<SessionRecord | undefined> {
    const [row] = await this.db.select().from(sessions).where(eq(sessions.id, id));
    return row ? toSessionRecord(row) : undefined;
  }

  async createSession(record: SessionRecord): Promise<void> {
    await this.db.insert(sessions).values(fromSessionRecord(record));
    await this.db.delete(sessions).where(lte(sessions.expiresAt, record.createdAt));
  }

  async touchSession(id: string, lastActiveAt: Date): Promise<void> {
    await this.db
      .update(sessions)
      .set({ lastActiveAt })
      .where(and(eq(sessions.id, id), lt(sessions.lastActiveAt, lastActiveAt)));
  }

  async deleteSession(id: string): Promise<boolean> {
    const rows = await this.db
      .delete(sessions)
      .where(eq(sessions.id, id))
      .returning({ id: sessions.id });
    return rows.length > 0;
  }

  async listUserSessions(userId: string): Promise<SessionRecord[]> {
    const rows = await this.db.select().from(sessions).where(eq(sessions.userId, userId));
    return rows.map(toSessionRecord);
  }

  async deleteUserSessions(userId: string): Promise<void> {
    await this.db.delete(sessions).where(eq(sessions.userId, userId));
  }

  // ---------------------------------------------------------------- refresh tokens

  async getRefreshToken(id: string): Promise<RefreshTokenRecord | undefined> {
    const [row] = await this.db.select().from(refreshTokens).where(eq(refreshTokens.id, id));
    return row ? toRefreshTokenRecord(row) : undefined;
  }

  async saveRefreshToken(record: RefreshTokenRecord): Promise<void> {
    // A token saved into a revoked family is born revoked: revocation covers later tokens too.
    await this.db.insert(refreshTokens).values({
      id: record.id,
      familyId: record.familyId,
      userId: record.userId,
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
      familyExpiresAt: record.familyExpiresAt,
      usedAt: record.usedAt ?? null,
      claims: record.claims ?? null,
      revoked: sql`exists (select 1 from ${refreshTokens} where ${refreshTokens.familyId} = ${record.familyId} and ${refreshTokens.revoked})`,
    });
    // Families past their absolute expiry, with their revocations, which no longer matter.
    await this.db
      .delete(refreshTokens)
      .where(
        inArray(
          refreshTokens.id,
          this.lockedRefreshTokenIds(lte(refreshTokens.familyExpiresAt, record.createdAt)),
        ),
      );
  }

  async markRefreshTokenUsed(id: string, at: Date): Promise<boolean> {
    const rows = await this.db
      .update(refreshTokens)
      .set({ usedAt: at })
      .where(and(eq(refreshTokens.id, id), isNull(refreshTokens.usedAt)))
      .returning({ id: refreshTokens.id });
    return rows.length > 0;
  }

  async revokeRefreshTokenFamily(familyId: string): Promise<void> {
    await this.revokeRefreshTokens(eq(refreshTokens.familyId, familyId));
  }

  async isRefreshTokenFamilyRevoked(familyId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: refreshTokens.id })
      .from(refreshTokens)
      .where(and(eq(refreshTokens.familyId, familyId), eq(refreshTokens.revoked, true)))
      .limit(1);
    return row !== undefined;
  }

  async revokeUserRefreshTokens(userId: string): Promise<void> {
    await this.revokeRefreshTokens(eq(refreshTokens.userId, userId));
  }

  // ---------------------------------------------------------------- OIDC logins

  async saveOidcState(transaction: OidcTransaction): Promise<void> {
    await this.db.insert(oidcLogins).values(fromOidcTransaction(transaction));
    await this.db.delete(oidcLogins).where(lte(oidcLogins.expiresAt, transaction.createdAt));
    const overCap = this.db
      .select({ state: oidcLogins.state })
      .from(oidcLogins)
      .orderBy(desc(oidcLogins.expiresAt), desc(oidcLogins.state))
      .offset(this.maxPending);
    await this.db.delete(oidcLogins).where(inArray(oidcLogins.state, overCap));
  }

  async consumeOidcState(state: string): Promise<OidcTransaction | undefined> {
    const [row] = await this.db.delete(oidcLogins).where(eq(oidcLogins.state, state)).returning();
    return row ? toOidcTransaction(row) : undefined;
  }

  // ---------------------------------------------------------------- email tokens

  async saveEmailToken(record: EmailTokenRecord): Promise<void> {
    await this.db.insert(emailTokens).values(fromEmailTokenRecord(record));
    await this.db.delete(emailTokens).where(lte(emailTokens.expiresAt, record.createdAt));
    const overCap = this.db
      .select({ id: emailTokens.id })
      .from(emailTokens)
      .orderBy(desc(emailTokens.expiresAt), desc(emailTokens.id))
      .offset(this.maxPending);
    await this.db.delete(emailTokens).where(inArray(emailTokens.id, overCap));
  }

  async consumeEmailToken(
    id: string,
    purpose: EmailTokenPurpose,
  ): Promise<EmailTokenRecord | undefined> {
    const [row] = await this.db
      .delete(emailTokens)
      .where(and(eq(emailTokens.id, id), eq(emailTokens.purpose, purpose)))
      .returning();
    return row ? toEmailTokenRecord(row) : undefined;
  }

  async deleteUserEmailTokens(userId: string, purpose: EmailTokenPurpose): Promise<void> {
    await this.db
      .delete(emailTokens)
      .where(and(eq(emailTokens.userId, userId), eq(emailTokens.purpose, purpose)));
  }

  // ---------------------------------------------------------------- helpers

  private async revokeRefreshTokens(where: SQL): Promise<void> {
    await this.db
      .update(refreshTokens)
      .set({ revoked: true })
      .where(inArray(refreshTokens.id, this.lockedRefreshTokenIds(where)));
  }

  /** The matching ids, locked `FOR UPDATE` in `id` order, so concurrent multi-row writes queue. */
  private lockedRefreshTokenIds(where: SQL) {
    return this.db
      .select({ id: refreshTokens.id })
      .from(refreshTokens)
      .where(where)
      .orderBy(refreshTokens.id)
      .for("update");
  }
}

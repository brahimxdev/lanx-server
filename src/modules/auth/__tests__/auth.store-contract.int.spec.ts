import type {
  EmailTokenPurpose,
  EmailTokenRecord,
  EmailTokenStore,
  OidcStateStore,
  OidcTransaction,
  RefreshTokenRecord,
  RefreshTokenStore,
  SessionRecord,
  SessionStore,
} from "@nestjs/authentication";
import { authenticationStoreContract } from "@nestjs/authentication/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { users } from "@/modules/users/users.tables.js";
import { insertUser } from "../../../../test/factories/users.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { emailTokens, refreshTokens, sessions } from "../auth.tables.js";
import { DrizzleAuthenticationStore } from "../drizzle-authentication.store.js";

const MAX_PENDING = 3;

/** The store with a small cap, so the contract's `maxPending` cases run. */
class CappedStore extends DrizzleAuthenticationStore {
  protected override readonly maxPending = MAX_PENDING;
}

type ContractStores = SessionStore & RefreshTokenStore & OidcStateStore & EmailTokenStore;

/**
 * The contract's user ids are `user-<uuid>` with no users row, but our `user_id` is a uuid FK to
 * `users` (so a deleted user's credentials cascade). This adapter strips the prefix on the way
 * in, creates the user before a save, and puts the prefix back on what comes out. It only touches
 * `userId`: every contract case runs against the store unchanged.
 */
const withRealUsers = (store: ContractStores, db: TestDatabase): ContractStores => {
  const PREFIX = "user-";
  const toDb = (userId: string) =>
    userId.startsWith(PREFIX) ? userId.slice(PREFIX.length) : userId;
  const fromDb = <T extends { userId: string }>(record: T): T => ({
    ...record,
    userId: `${PREFIX}${record.userId}`,
  });
  const ensureUser = async (userId: string) => {
    const id = toDb(userId);
    await db
      .insert(users)
      .values({ id, email: `${id}@contract.test`, name: "Contract User" })
      .onConflictDoNothing();
    return id;
  };
  const maybe = <T extends { userId: string }>(record: T | undefined) =>
    record ? fromDb(record) : undefined;

  return {
    getSession: async (id: string) => maybe(await store.getSession(id)),
    createSession: async (record: SessionRecord) =>
      store.createSession({ ...record, userId: await ensureUser(record.userId) }),
    touchSession: (id: string, at: Date) => store.touchSession(id, at),
    deleteSession: (id: string) => store.deleteSession(id),
    listUserSessions: async (userId: string) =>
      (await store.listUserSessions(toDb(userId))).map(fromDb),
    deleteUserSessions: (userId: string) => store.deleteUserSessions(toDb(userId)),

    getRefreshToken: async (id: string) => maybe(await store.getRefreshToken(id)),
    saveRefreshToken: async (record: RefreshTokenRecord) =>
      store.saveRefreshToken({ ...record, userId: await ensureUser(record.userId) }),
    markRefreshTokenUsed: (id: string, at: Date) => store.markRefreshTokenUsed(id, at),
    revokeRefreshTokenFamily: (familyId: string) => store.revokeRefreshTokenFamily(familyId),
    isRefreshTokenFamilyRevoked: (familyId: string) => store.isRefreshTokenFamilyRevoked(familyId),
    revokeUserRefreshTokens: (userId: string) => store.revokeUserRefreshTokens(toDb(userId)),

    // `link.userId` is free text (no FK): passed through as is.
    saveOidcState: (transaction: OidcTransaction) => store.saveOidcState(transaction),
    consumeOidcState: (state: string) => store.consumeOidcState(state),

    saveEmailToken: async (record: EmailTokenRecord) =>
      store.saveEmailToken({ ...record, userId: await ensureUser(record.userId) }),
    consumeEmailToken: async (id: string, purpose: EmailTokenPurpose) =>
      maybe(await store.consumeEmailToken(id, purpose)),
    deleteUserEmailTokens: (userId: string, purpose: EmailTokenPurpose) =>
      store.deleteUserEmailTokens(toDb(userId), purpose),
  };
};

describe("DrizzleAuthenticationStore", () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = connectTestDatabase();
    await truncateAllTables(db);
  });

  afterAll(async () => {
    await truncateAllTables(db);
    await closeTestDatabase(db);
  });

  describe("contract", () => {
    const cases = authenticationStoreContract(
      async () => {
        // The maxPending cases need the pending tables empty.
        await db.execute(sql`truncate table sessions, refresh_tokens, oidc_logins, email_tokens`);
        const stores = withRealUsers(new CappedStore(db), db);
        return {
          sessions: stores,
          refreshTokens: stores,
          oidcStates: stores,
          emailTokens: stores,
        };
      },
      {
        contracts: ["sessions", "refreshTokens", "oidcStates", "emailTokens"],
        concurrent: true,
        maxPending: MAX_PENDING,
      },
    );
    for (const c of cases) it(c.name, () => c.run());
  });

  it("deleting a user deletes their sessions, refresh tokens and email tokens", async () => {
    const store = new DrizzleAuthenticationStore(db);
    const user = await insertUser(db);
    const other = await insertUser(db);
    const at = new Date("2026-12-08T10:00:00.000Z");
    const later = new Date("2026-12-09T10:00:00.000Z");
    for (const { id: userId } of [user, other]) {
      await store.createSession({
        id: `s-${userId}`,
        userId,
        createdAt: at,
        expiresAt: later,
        lastActiveAt: at,
      });
      await store.saveRefreshToken({
        id: `r-${userId}`,
        familyId: `f-${userId}`,
        userId,
        createdAt: at,
        expiresAt: later,
        familyExpiresAt: later,
      });
      await store.saveEmailToken({
        id: `e-${userId}`,
        purpose: "email-verification",
        userId,
        email: "owner@example.test",
        createdAt: at,
        expiresAt: later,
      });
    }

    await db.delete(users).where(eq(users.id, user.id));

    const ownersOf = async (table: typeof sessions | typeof refreshTokens | typeof emailTokens) =>
      (await db.select({ userId: table.userId }).from(table)).map((row) => row.userId);
    expect(await ownersOf(sessions)).toEqual([other.id]);
    expect(await ownersOf(refreshTokens)).toEqual([other.id]);
    expect(await ownersOf(emailTokens)).toEqual([other.id]);
  });
});

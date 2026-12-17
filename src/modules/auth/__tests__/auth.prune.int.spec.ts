import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { insertUser } from "../../../../test/factories/users.js";
import { FakeClock } from "../../../../test/fakes/clock.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { authCodes, emailTokens, oidcLogins, refreshTokens, sessions } from "../auth.tables.js";
import { AuthRepository, REFRESH_TOKEN_GRACE_MS } from "../auth.repository.js";

const HOUR = 60 * 60 * 1000;

describe("AuthRepository.pruneExpired", () => {
  let db: TestDatabase;
  let clock: FakeClock;
  let repository: AuthRepository;
  let userId: string;

  beforeAll(() => {
    db = connectTestDatabase();
    repository = new AuthRepository(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    clock = new FakeClock();
    userId = (await insertUser(db)).id;
  });

  afterAll(async () => {
    await closeTestDatabase(db);
  });

  const ago = (ms: number) => new Date(clock.now().getTime() - ms);
  const ahead = (ms: number) => new Date(clock.now().getTime() + ms);

  const insertSession = (id: string, expiresAt: Date) =>
    db.insert(sessions).values({
      id,
      userId,
      createdAt: ago(24 * HOUR),
      expiresAt,
      lastActiveAt: ago(24 * HOUR),
    });
  const insertRefreshToken = (id: string, expiresAt: Date, familyExpiresAt: Date) =>
    db.insert(refreshTokens).values({
      id,
      familyId: "family",
      userId,
      createdAt: ago(30 * 24 * HOUR),
      expiresAt,
      familyExpiresAt,
    });
  const insertOidcLogin = (state: string, expiresAt: Date) =>
    db.insert(oidcLogins).values({
      state,
      provider: "google",
      codeVerifier: "verifier",
      createdAt: ago(HOUR),
      expiresAt,
    });
  const insertEmailToken = (id: string, expiresAt: Date) =>
    db.insert(emailTokens).values({
      id,
      purpose: "password-reset",
      userId,
      email: "owner@example.test",
      createdAt: ago(HOUR),
      expiresAt,
    });

  const insertAuthCode = (purpose: "password-reset" | "email-verification", expiresAt: Date) =>
    db.insert(authCodes).values({
      userId,
      purpose,
      codeHash: "hash",
      tokenCiphertext: "sealed",
      createdAt: ago(HOUR),
      expiresAt,
    });

  const ids = async () => ({
    sessions: (await db.select({ id: sessions.id }).from(sessions)).map((r) => r.id).sort(),
    refreshTokens: (await db.select({ id: refreshTokens.id }).from(refreshTokens))
      .map((r) => r.id)
      .sort(),
    oidcLogins: (await db.select({ id: oidcLogins.state }).from(oidcLogins))
      .map((r) => r.id)
      .sort(),
    emailTokens: (await db.select({ id: emailTokens.id }).from(emailTokens))
      .map((r) => r.id)
      .sort(),
    authCodes: (await db.select({ purpose: authCodes.purpose }).from(authCodes))
      .map((r) => r.purpose)
      .sort(),
  });

  it("deletes only rows past each cutoff, and a second run deletes nothing", async () => {
    await insertSession("session-expired", ago(1));
    await insertSession("session-at-now", clock.now());
    await insertSession("session-live", ahead(1));

    const familyLive = ahead(30 * 24 * HOUR);
    await insertRefreshToken("rt-family-expired", ahead(HOUR), ago(1));
    await insertRefreshToken("rt-family-at-now", ago(HOUR), clock.now());
    await insertRefreshToken("rt-past-grace", ago(REFRESH_TOKEN_GRACE_MS + 1), familyLive);
    await insertRefreshToken("rt-at-grace", ago(REFRESH_TOKEN_GRACE_MS), familyLive);
    await insertRefreshToken("rt-within-grace", ago(REFRESH_TOKEN_GRACE_MS - 1), familyLive);
    await insertRefreshToken("rt-live", ahead(HOUR), familyLive);

    await insertOidcLogin("oidc-expired", ago(1));
    await insertOidcLogin("oidc-live", ahead(1));

    await insertEmailToken("email-expired", ago(1));
    await insertEmailToken("email-live", ahead(1));

    await insertAuthCode("email-verification", ago(1));
    await insertAuthCode("password-reset", ahead(1));

    await expect(repository.pruneExpired(clock.now(), 500)).resolves.toEqual({
      sessions: 1,
      refreshTokens: 2,
      oidcLogins: 1,
      emailTokens: 1,
      userSessions: 0,
      authCodes: 1,
    });
    expect(await ids()).toEqual({
      sessions: ["session-at-now", "session-live"],
      refreshTokens: ["rt-at-grace", "rt-family-at-now", "rt-live", "rt-within-grace"],
      oidcLogins: ["oidc-live"],
      emailTokens: ["email-live"],
      authCodes: ["password-reset"],
    });

    // Redelivered job: nothing left to delete, nothing changes.
    await expect(repository.pruneExpired(clock.now(), 500)).resolves.toEqual({
      sessions: 0,
      refreshTokens: 0,
      oidcLogins: 0,
      emailTokens: 0,
      userSessions: 0,
      authCodes: 0,
    });
    expect((await ids()).sessions).toEqual(["session-at-now", "session-live"]);
  });

  it("deletes in batches until a batch comes up short", async () => {
    for (let i = 0; i < 5; i++) await insertEmailToken(`expired-${i}`, ago(1 + i));
    await insertEmailToken("live", ahead(1));

    const result = await repository.pruneExpired(clock.now(), 2);

    expect(result.emailTokens).toBe(5);
    expect((await ids()).emailTokens).toEqual(["live"]);
  });

  it("uses the time it is given: rows expire as the clock moves", async () => {
    await insertOidcLogin("oidc", ahead(10 * 60 * 1000));

    await expect(repository.pruneExpired(clock.now(), 500)).resolves.toMatchObject({
      oidcLogins: 0,
    });
    clock.advance(10 * 60 * 1000 + 1);
    await expect(repository.pruneExpired(clock.now(), 500)).resolves.toMatchObject({
      oidcLogins: 1,
    });
  });
});

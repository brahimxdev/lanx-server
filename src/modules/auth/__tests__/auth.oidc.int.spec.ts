import type { OidcProfile } from "@nestjs/authentication";
import { Controller, Get, type INestApplication } from "@nestjs/common";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CurrentOwner } from "@/core/http/index.js";
import { oidcLogins, sessions } from "@/modules/auth/auth.tables.js";
import { LanxOidcAccountResolver } from "@/modules/auth/oidc-account.resolver.js";
import { userIdentities, users } from "@/modules/users/users.tables.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
import { TEST_AUTH_CONFIG } from "../../../../test/fakes/auth-config.js";
import { FakeOidcProviders } from "../../../../test/fakes/oidc-providers.js";
import { insertUser, insertVerifiedUser } from "../../../../test/factories/users.js";
import { createAuthTestApp } from "../../../../test/helpers/auth-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";

const NOW = new Date("2026-12-13T10:05:00.000Z");
const MINUTE_MS = 60 * 1000;
const CALLBACK_PAGE = "http://localhost:3001/auth/callback";
/** The test app has no global prefix; the package redirects to the prefixed path. */
const PREFIX = "/api/v1";
const COMPLETE_PATH = `${PREFIX}/auth/oidc/complete`;

type Provider = "google" | "github";

/** An owner route, to prove a hand-over session never stands in for a bearer token. */
@Controller("probe")
class OwnerProbeController {
  @Get("owner")
  owner(@CurrentOwner() ownerId: string) {
    return { ownerId };
  }
}

const setCookies = (res: request.Response): string[] =>
  ([] as string[]).concat(res.headers["set-cookie"] ?? []);

/** `name=value` of the cookie the response set, for a later request's `Cookie` header. */
const cookiePair = (res: request.Response, name: RegExp): string | undefined =>
  setCookies(res)
    .find((cookie) => name.test(cookie.split("=")[0] ?? ""))
    ?.split(";")[0];

const TX_COOKIE = /^(__Host-)?oidc_tx$/;
const SESSION_COOKIE = /^(__Host-)?sid$/;
const REFRESH_COOKIE = /^refreshToken$/;

const locationOf = (res: request.Response): URL =>
  new URL(res.headers.location ?? "", "http://api.test");

const redirectErrorOf = (res: request.Response): string | null => {
  expect(res.status).toBe(302);
  const location = locationOf(res);
  expect(`${location.origin}${location.pathname}`).toBe(CALLBACK_PAGE);
  return location.searchParams.get("error");
};

const profileOf = (overrides: Partial<OidcProfile> = {}): OidcProfile => ({
  provider: "google",
  subject: `sub-${crypto.randomUUID()}`,
  email: `ada-${crypto.randomUUID()}@example.test`,
  emailVerified: true,
  name: "Ada Lovelace",
  claims: {},
  ...overrides,
});

/** Google and GitHub sign-in (TRD §5.2, §6), §9 rows 13–17. */
describe("OIDC sign-in", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let clock: FakeClock;
  let providers: FakeOidcProviders;

  beforeAll(async () => {
    db = connectTestDatabase();
    redis = connectTestRedis();
    ({ app, clock } = await createAuthTestApp(db, { controllers: [OwnerProbeController] }));
    providers = new FakeOidcProviders(() => clock.now());
    vi.stubGlobal("fetch", providers.fetch);
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await app.close();
    await redis.quit();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    await flushTestRedis(redis);
    clock.set(NOW);
    providers.reset();
  });

  const http = () => request(app.getHttpServer());

  const login = (provider: Provider, query: Record<string, string> = {}) =>
    http().get(`/auth/oidc/${provider}/login`).query(query);

  /** The provider's answer to a login: the browser comes back with the code and the cookie. */
  const callback = async (provider: Provider, loginRes: request.Response) => {
    expect(loginRes.status).toBe(302);
    const { code, state } = providers.approve(loginRes.headers.location ?? "");
    return http()
      .get(`/auth/oidc/${provider}/callback`)
      .query({ code, state })
      .set("Cookie", cookiePair(loginRes, TX_COOKIE) ?? "");
  };

  /** Follows the callback's redirect to the exchange, with the session cookie it set. */
  const complete = (callbackRes: request.Response) => {
    expect(callbackRes.status).toBe(302);
    const location = locationOf(callbackRes);
    expect(location.pathname).toBe(COMPLETE_PATH);
    return http()
      .get(`${location.pathname.slice(PREFIX.length)}${location.search}`)
      .set("Cookie", cookiePair(callbackRes, SESSION_COOKIE) ?? "");
  };

  const signInWith = async (provider: Provider, query: Record<string, string> = {}) => {
    const callbackRes = await callback(provider, await login(provider, query));
    return { callbackRes, completeRes: await complete(callbackRes) };
  };

  const identitiesOf = (userId: string) =>
    db.select().from(userIdentities).where(eq(userIdentities.userId, userId));

  describe("GET /auth/oidc/:provider/login", () => {
    it("redirects to Google with PKCE (S256), state and nonce, and sets the transaction cookie", async () => {
      const res = await login("google");

      expect(res.status).toBe(302);
      const location = new URL(res.headers.location ?? "");
      expect(`${location.origin}${location.pathname}`).toBe("https://google.fake.test/authorize");
      const params = location.searchParams;
      expect(params.get("code_challenge_method")).toBe("S256");
      expect(params.get("code_challenge")).toMatch(/^[\w-]{43}$/);
      expect(params.get("state")).toBeTruthy();
      expect(params.get("nonce")).toBeTruthy();
      expect(params.get("client_id")).toBe("test-google-client");
      expect(params.get("redirect_uri")).toBe(
        "http://localhost:3000/api/v1/auth/oidc/google/callback",
      );

      const txCookie = setCookies(res).find((c) => TX_COOKIE.test(c.split("=")[0] ?? ""));
      expect(txCookie).toMatch(/HttpOnly/i);
      expect(txCookie).toMatch(/SameSite=Lax/i);
      const [stored] = await db.select().from(oidcLogins);
      expect(stored?.state).toBe(params.get("state"));
      expect(stored?.provider).toBe("google");
    });

    it("redirects to GitHub (OAuth 2.0, PKCE)", async () => {
      const res = await login("github");
      const location = new URL(res.headers.location ?? "");
      expect(`${location.origin}${location.pathname}`).toBe(
        "https://github.com/login/oauth/authorize",
      );
      expect(location.searchParams.get("code_challenge_method")).toBe("S256");
    });

    it("answers 404 for a provider Lanx doesn't know", async () => {
      const res = await login("gitlab" as Provider);
      expect(res.status).toBe(404);
      expect(res.body.errorCode).toBe("NOT_FOUND");
    });

    it("answers 404 for a known provider that isn't configured", async () => {
      const { app: googleOnly } = await createAuthTestApp(db, {
        authConfig: { oidc: { google: TEST_AUTH_CONFIG.oidc.google } } as never,
      });
      try {
        const github = await request(googleOnly.getHttpServer()).get("/auth/oidc/github/login");
        expect(github.status).toBe(404);
        const google = await request(googleOnly.getHttpServer()).get("/auth/oidc/google/login");
        expect(google.status).toBe(302);
      } finally {
        await googleOnly.close();
      }
    });

    it("refuses an absolute redirectTo with 422", async () => {
      const res = await login("google", { redirectTo: "https://evil.test/x" });
      expect(res.status).toBe(422);
      expect(res.body.errorCode).toBe("VALIDATION_FAILED");
    });
  });

  describe("callback and token exchange", () => {
    it("creates a verified user without a password for a new verified Google email, then hands over tokens", async () => {
      providers.googleIdentity = {
        sub: "g-new",
        email: "new@example.test",
        email_verified: true,
        name: "New Person",
      };

      const { callbackRes, completeRes } = await signInWith("google", {
        redirectTo: "/dashboard?tab=1",
      });

      expect(cookiePair(callbackRes, SESSION_COOKIE)).toBeTruthy();
      expect(completeRes.status).toBe(302);
      const landing = locationOf(completeRes);
      expect(`${landing.origin}${landing.pathname}`).toBe(CALLBACK_PAGE);
      expect(landing.searchParams.get("redirectTo")).toBe("/dashboard?tab=1");
      expect(landing.searchParams.get("error")).toBeNull();

      const [user] = await db.select().from(users).where(eq(users.email, "new@example.test"));
      expect(user).toMatchObject({
        firstName: "New",
        lastName: "Person",
        passwordHash: null,
        emailVerifiedAt: NOW,
      });
      expect(await identitiesOf(user?.id ?? "")).toMatchObject([
        { provider: "google", subject: "g-new", email: "new@example.test" },
      ]);

      // The session only lived for the hand-over.
      expect(await db.select().from(sessions)).toHaveLength(0);

      const refreshCookie = setCookies(completeRes).find((c) => c.startsWith("refreshToken="));
      expect(refreshCookie).toContain("HttpOnly");
      expect(refreshCookie).toContain("Path=/api/v1/auth");
      const refreshed = await http()
        .post("/auth/refresh")
        .set("X-Requested-With", "lanx")
        .set("Cookie", cookiePair(completeRes, REFRESH_COOKIE) ?? "");
      expect(refreshed.status).toBe(200);
      expect(refreshed.body.user).toMatchObject({
        id: user?.id,
        emailVerified: true,
        hasPassword: false,
      });
    });

    it("lands on the web app's callback page without redirectTo when none was given", async () => {
      providers.googleIdentity = {
        sub: "g-plain",
        email: "plain@example.test",
        email_verified: true,
      };
      const { completeRes } = await signInWith("google");
      expect(completeRes.headers.location).toBe(CALLBACK_PAGE);
    });

    it("signs a known identity into the same user", async () => {
      providers.googleIdentity = {
        sub: "g-known",
        email: "known@example.test",
        email_verified: true,
      };
      await signInWith("google");
      const { completeRes } = await signInWith("google");

      expect(redirectErrorOf(completeRes)).toBeNull();
      expect(await db.select().from(users)).toHaveLength(1);
      expect(await db.select().from(userIdentities)).toHaveLength(1);
    });

    it("links a verified local account with the same email", async () => {
      const local = await insertVerifiedUser(db, {
        email: "local@example.test",
        passwordHash: "x",
      });
      providers.googleIdentity = {
        sub: "g-local",
        email: "local@example.test",
        email_verified: true,
      };

      const { completeRes } = await signInWith("google");

      expect(redirectErrorOf(completeRes)).toBeNull();
      expect(await db.select().from(users)).toHaveLength(1);
      expect(await identitiesOf(local.id)).toMatchObject([
        { provider: "google", subject: "g-local" },
      ]);
    });

    // §9 row 14
    it("refuses an unverified local account with the same email: auth_oidc_account_not_linkable", async () => {
      await insertUser(db, { email: "squatter@example.test", passwordHash: "x" });
      providers.googleIdentity = {
        sub: "g-victim",
        email: "squatter@example.test",
        email_verified: true,
      };

      const callbackRes = await callback("google", await login("google"));

      expect(redirectErrorOf(callbackRes)).toBe("auth_oidc_account_not_linkable");
      expect(cookiePair(callbackRes, SESSION_COOKIE)).toBeUndefined();
      expect(await db.select().from(userIdentities)).toHaveLength(0);
      expect(await db.select().from(sessions)).toHaveLength(0);
    });

    // §9 row 15
    it("refuses a GitHub account without a verified primary email: auth_oidc_email_unverified", async () => {
      providers.githubAccount = {
        id: 42,
        login: "octo",
        emails: [
          { email: "octo@example.test", primary: true, verified: false },
          { email: "other@example.test", primary: false, verified: true },
        ],
      };

      const callbackRes = await callback("github", await login("github"));

      expect(redirectErrorOf(callbackRes)).toBe("auth_oidc_email_unverified");
      expect(await db.select().from(users)).toHaveLength(0);
    });

    it("refuses a Google email the provider didn't verify: auth_oidc_email_unverified", async () => {
      providers.googleIdentity = { sub: "g-unv", email: "unv@example.test", email_verified: false };
      const callbackRes = await callback("google", await login("google"));
      expect(redirectErrorOf(callbackRes)).toBe("auth_oidc_email_unverified");
    });

    it("refuses a Google account with no email: auth_oidc_email_unverified", async () => {
      providers.googleIdentity = { sub: "g-none" };
      const callbackRes = await callback("google", await login("google"));
      expect(redirectErrorOf(callbackRes)).toBe("auth_oidc_email_unverified");
    });

    it("signs up through GitHub with its verified primary email, named by login when it has no name", async () => {
      providers.githubAccount = {
        id: 7,
        login: "octocat",
        emails: [{ email: "octocat@example.test", primary: true, verified: true }],
      };

      const { completeRes } = await signInWith("github");

      expect(redirectErrorOf(completeRes)).toBeNull();
      const [user] = await db.select().from(users);
      expect(user).toMatchObject({
        email: "octocat@example.test",
        firstName: "octocat",
        lastName: null,
      });
      expect(await identitiesOf(user?.id ?? "")).toMatchObject([
        { provider: "github", subject: "7" },
      ]);
    });

    // §9 row 13
    describe("state", () => {
      beforeEach(() => {
        providers.googleIdentity = {
          sub: "g-state",
          email: "state@example.test",
          email_verified: true,
        };
      });

      it("refuses a forged state (no matching cookie): auth_oidc_failed", async () => {
        const loginRes = await login("google");
        const { code, state } = providers.approve(loginRes.headers.location ?? "");
        const res = await http()
          .get("/auth/oidc/google/callback")
          .query({ code, state })
          .set("Cookie", "oidc_tx=forged");
        expect(redirectErrorOf(res)).toBe("auth_oidc_failed");
        expect(await db.select().from(users)).toHaveLength(0);
      });

      it("refuses a replayed callback: auth_oidc_failed", async () => {
        const loginRes = await login("google");
        const { code, state } = providers.approve(loginRes.headers.location ?? "");
        const replay = () =>
          http()
            .get("/auth/oidc/google/callback")
            .query({ code, state })
            .set("Cookie", cookiePair(loginRes, TX_COOKIE) ?? "");

        expect((await replay()).headers.location).toBe(COMPLETE_PATH);
        expect(redirectErrorOf(await replay())).toBe("auth_oidc_failed");
      });

      it("refuses an expired login (over 10 minutes): auth_oidc_failed", async () => {
        const loginRes = await login("google");
        clock.advance(11 * MINUTE_MS);
        expect(redirectErrorOf(await callback("google", loginRes))).toBe("auth_oidc_failed");
      });

      it("refuses a provider error on the callback: auth_oidc_failed", async () => {
        const loginRes = await login("google");
        const { state } = providers.approve(loginRes.headers.location ?? "");
        const res = await http()
          .get("/auth/oidc/google/callback")
          .query({ error: "access_denied", state })
          .set("Cookie", cookiePair(loginRes, TX_COOKIE) ?? "");
        expect(redirectErrorOf(res)).toBe("auth_oidc_failed");
      });
    });

    // §9 row 17
    it("redirects with auth_oidc_failed when the provider is down", async () => {
      providers.googleIdentity = {
        sub: "g-down",
        email: "down@example.test",
        email_verified: true,
      };
      const loginRes = await login("google");
      providers.down = true;

      expect(redirectErrorOf(await callback("google", loginRes))).toBe("auth_oidc_failed");
      expect(await db.select().from(sessions)).toHaveLength(0);
    });
  });

  describe("GET /auth/oidc/complete", () => {
    it("redirects with auth_oidc_failed without a session, and sets no refresh cookie", async () => {
      const res = await http().get("/auth/oidc/complete");
      expect(redirectErrorOf(res)).toBe("auth_oidc_failed");
      expect(cookiePair(res, REFRESH_COOKIE)).toBeUndefined();
    });

    it("redirects with auth_oidc_failed for an unknown session cookie", async () => {
      const res = await http().get("/auth/oidc/complete").set("Cookie", "sid=unknown");
      expect(redirectErrorOf(res)).toBe("auth_oidc_failed");
    });

    it("refuses a session older than 10 minutes", async () => {
      providers.googleIdentity = { sub: "g-old", email: "old@example.test", email_verified: true };
      const callbackRes = await callback("google", await login("google"));
      clock.advance(11 * MINUTE_MS);

      const res = await complete(callbackRes);

      expect(redirectErrorOf(res)).toBe("auth_oidc_failed");
      expect(cookiePair(res, REFRESH_COOKIE)).toBeUndefined();
    });

    it("drops a redirectTo that isn't a relative path", async () => {
      providers.googleIdentity = {
        sub: "g-redir",
        email: "redir@example.test",
        email_verified: true,
      };
      const callbackRes = await callback("google", await login("google"));
      const res = await http()
        .get("/auth/oidc/complete")
        .query({ redirectTo: "https://evil.test" })
        .set("Cookie", cookiePair(callbackRes, SESSION_COOKIE) ?? "");

      expect(res.headers.location).toBe(CALLBACK_PAGE);
      expect(cookiePair(res, REFRESH_COOKIE)).toBeTruthy();
    });

    it("never authenticates an owner route with the hand-over session", async () => {
      providers.googleIdentity = {
        sub: "g-probe",
        email: "probe@example.test",
        email_verified: true,
      };
      const callbackRes = await callback("google", await login("google"));

      const res = await http()
        .get("/probe/owner")
        .set("Cookie", cookiePair(callbackRes, SESSION_COOKIE) ?? "");

      expect(res.status).toBe(401);
    });
  });

  describe("LanxOidcAccountResolver", () => {
    const resolver = () => app.get(LanxOidcAccountResolver);
    const resolve = (profile: OidcProfile, linkTo?: { id: string }) =>
      resolver().resolveUser(profile, { accessToken: "at" }, linkTo ? { linkTo } : {});

    it("creates a verified user without a password and links the identity", async () => {
      const profile = profileOf();
      const { id } = await resolve(profile);

      const [user] = await db.select().from(users).where(eq(users.id, id));
      expect(user).toMatchObject({
        email: profile.email,
        passwordHash: null,
        emailVerifiedAt: NOW,
      });
      expect(await identitiesOf(id)).toMatchObject([{ subject: profile.subject }]);
    });

    it("names a nameless profile after the email's local part", async () => {
      const { name: _name, ...nameless } = profileOf({ email: "grace@example.test" });
      const { id } = await resolve(nameless);
      const [user] = await db.select().from(users).where(eq(users.id, id));
      expect(user).toMatchObject({ firstName: "grace", lastName: null });
    });

    it("takes the given_name and family_name claims over the display name", async () => {
      const profile = profileOf({
        name: "Ada King Lovelace",
        claims: { given_name: "Augusta Ada", family_name: "King" },
      });
      const { id } = await resolve(profile);
      const [user] = await db.select().from(users).where(eq(users.id, id));
      expect(user).toMatchObject({ firstName: "Augusta Ada", lastName: "King" });
    });

    it("signs in the identity's user", async () => {
      const owner = await insertVerifiedUser(db);
      const profile = profileOf();
      await db.insert(userIdentities).values({
        userId: owner.id,
        provider: "google",
        subject: profile.subject,
        email: null,
      });
      expect(await resolve(profile)).toEqual({ id: owner.id });
    });

    it("links to a verified local user", async () => {
      const local = await insertVerifiedUser(db);
      const profile = profileOf({ email: local.email });
      expect(await resolve(profile)).toEqual({ id: local.id });
      expect(await identitiesOf(local.id)).toHaveLength(1);
    });

    it("refuses an unverified local user with AUTH_OIDC_ACCOUNT_NOT_LINKABLE", async () => {
      const local = await insertUser(db);
      await expect(resolve(profileOf({ email: local.email }))).rejects.toMatchObject({
        code: "AUTH_OIDC_ACCOUNT_NOT_LINKABLE",
      });
      expect(await db.select().from(userIdentities)).toHaveLength(0);
    });

    it("refuses an unverified provider email with AUTH_OIDC_EMAIL_UNVERIFIED", async () => {
      await expect(resolve(profileOf({ emailVerified: false }))).rejects.toMatchObject({
        code: "AUTH_OIDC_EMAIL_UNVERIFIED",
      });
      expect(await db.select().from(users)).toHaveLength(0);
    });

    it("refuses the link flow with FORBIDDEN", async () => {
      const owner = await insertVerifiedUser(db);
      await expect(resolve(profileOf(), { id: owner.id })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    });

    it("refuses a second identity at the same provider for one user", async () => {
      const local = await insertVerifiedUser(db);
      await db.insert(userIdentities).values({
        userId: local.id,
        provider: "google",
        subject: "g-first",
        email: local.email,
      });
      await expect(resolve(profileOf({ email: local.email }))).rejects.toMatchObject({
        code: "AUTH_OIDC_ACCOUNT_NOT_LINKABLE",
      });
      expect(await identitiesOf(local.id)).toMatchObject([{ subject: "g-first" }]);
    });

    // §9 row 16
    it("gives one user and one link when the same new identity resolves twice at once", async () => {
      const profile = profileOf();
      const [first, second] = await Promise.all([resolve(profile), resolve(profile)]);

      expect(first).toEqual(second);
      expect(await db.select().from(users)).toHaveLength(1);
      expect(await db.select().from(userIdentities)).toHaveLength(1);
    });

    it("gives one link when the same identity links to a local user twice at once", async () => {
      const local = await insertVerifiedUser(db);
      const profile = profileOf({ email: local.email });
      const results = await Promise.all([resolve(profile), resolve(profile)]);

      expect(results).toEqual([{ id: local.id }, { id: local.id }]);
      expect(await db.select().from(userIdentities)).toHaveLength(1);
    });

    describe("ownership isolation", () => {
      it("signs in the identity's owner, never the user who has the provider's email", async () => {
        const a = await insertVerifiedUser(db);
        const b = await insertVerifiedUser(db);
        const profile = profileOf({ email: a.email });
        await db.insert(userIdentities).values({
          userId: b.id,
          provider: "google",
          subject: profile.subject,
          email: b.email,
        });

        expect(await resolve(profile)).toEqual({ id: b.id });
        expect(await identitiesOf(a.id)).toHaveLength(0);
        expect(await identitiesOf(b.id)).toMatchObject([{ subject: profile.subject }]);
      });

      it("links a new identity only to the user with the email, leaving others untouched", async () => {
        const a = await insertVerifiedUser(db);
        const b = await insertVerifiedUser(db);
        await db.insert(userIdentities).values({
          userId: b.id,
          provider: "github",
          subject: "gh-b",
          email: b.email,
        });

        expect(await resolve(profileOf({ email: a.email }))).toEqual({ id: a.id });
        expect(await identitiesOf(a.id)).toHaveLength(1);
        expect(await identitiesOf(b.id)).toMatchObject([{ provider: "github", subject: "gh-b" }]);
      });
    });
  });
});

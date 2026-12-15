import { PasswordHasher, TokenService } from "@nestjs/authentication";
import type { INestApplication } from "@nestjs/common";
import { asc, eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { refreshTokens, userSessions } from "@/modules/auth/auth.tables.js";
import { AuthRepository } from "@/modules/auth/auth.repository.js";
import { insertVerifiedUser } from "../../../../test/factories/users.js";
import { createAuthTestApp } from "../../../../test/helpers/auth-app.js";
import { authHeader, signInOnNewDevice } from "../../../../test/helpers/auth.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";

const PASSWORD = "correct horse battery";
const CSRF = { "X-Requested-With": "lanx" };
const LAPTOP = "laptop-device-id-0000000001";
const PHONE = "phone-device-id-00000000001";
const CHROME_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const MINUTE = 60 * 1000;

const setCookies = (res: request.Response): string[] =>
  ([] as string[]).concat(res.headers["set-cookie"] ?? []);

const cookieValue = (res: request.Response, name: string): string | undefined =>
  setCookies(res)
    .find((c) => c.startsWith(`${name}=`))
    ?.split(";")[0]
    ?.slice(name.length + 1);

describe("user sessions", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let hasher: PasswordHasher;
  let clock: FakeClock;

  beforeAll(async () => {
    db = connectTestDatabase();
    redis = connectTestRedis();
    ({ app, hasher, clock } = await createAuthTestApp(db));
  });

  afterAll(async () => {
    await app.close();
    await redis.quit();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    await flushTestRedis(redis);
  });

  const http = () => request(app.getHttpServer());

  const insertPasswordUser = async (email = "ada@example.com") =>
    insertVerifiedUser(db, { email, firstName: "Ada", passwordHash: await hasher.hash(PASSWORD) });

  const signIn = (
    email: string,
    { deviceId, cookie }: { deviceId?: string; cookie?: string } = {},
  ) => {
    const req = http()
      .post("/auth/sign-in")
      .set("User-Agent", CHROME_MAC)
      .send({ email, password: PASSWORD });
    if (deviceId) req.set("X-Device-Id", deviceId);
    if (cookie) req.set("Cookie", cookie);
    return req;
  };

  const refresh = (token: string, deviceId?: string) => {
    const req = http().post("/auth/refresh").set(CSRF).set("Cookie", `refreshToken=${token}`);
    return deviceId ? req.set("X-Device-Id", deviceId) : req;
  };

  const listSessions = (accessToken: string) =>
    http().get("/auth/sessions").set(authHeader(accessToken));

  const sessionRows = (userId: string) =>
    db
      .select()
      .from(userSessions)
      .where(eq(userSessions.userId, userId))
      .orderBy(asc(userSessions.createdAt), asc(userSessions.id));

  describe("one session per device", () => {
    it("a second sign-in from the same device reuses its session and retires the old refresh token", async () => {
      const user = await insertPasswordUser();

      const first = await signIn(user.email, { deviceId: LAPTOP });
      clock.advance(MINUTE);
      const second = await signIn(user.email, { deviceId: LAPTOP });

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      const rows = await sessionRows(user.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        signInMethod: "password",
        deviceLabel: "Chrome on macOS",
        revokedAt: null,
      });
      expect(rows[0]!.lastSignedInAt.getTime()).toBeGreaterThan(rows[0]!.createdAt.getTime());

      expect((await refresh(cookieValue(first, "refreshToken")!, LAPTOP)).status).toBe(401);
      expect((await refresh(cookieValue(second, "refreshToken")!, LAPTOP)).status).toBe(200);
    });

    it("recognises a browser by the lanx_did cookie it set", async () => {
      const user = await insertPasswordUser();

      const first = await signIn(user.email);
      const deviceCookie = cookieValue(first, "lanx_did");
      expect(deviceCookie).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(setCookies(first).find((c) => c.startsWith("lanx_did="))).toContain("HttpOnly");

      const second = await signIn(user.email, { cookie: `lanx_did=${deviceCookie}` });

      expect(cookieValue(second, "lanx_did")).toBeUndefined();
      expect(await sessionRows(user.id)).toHaveLength(1);
    });

    it("sign-ins from two devices give two sessions, and exactly one is current", async () => {
      const user = await insertPasswordUser();
      await signIn(user.email, { deviceId: LAPTOP });
      const phone = await signIn(user.email, { deviceId: PHONE });

      const res = await listSessions(phone.body.accessToken);

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(2);
      expect(res.body.data.filter((s: { current: boolean }) => s.current)).toHaveLength(1);
      expect(res.body.data[0]).toEqual({
        id: expect.any(String),
        current: expect.any(Boolean),
        deviceLabel: "Chrome on macOS",
        signInMethod: "password",
        userAgent: CHROME_MAC,
        ip: expect.any(String),
        createdAt: expect.any(String),
        lastSignedInAt: expect.any(String),
        lastActiveAt: expect.any(String),
      });
    });

    it("concurrent sign-ins from one device still give one session", async () => {
      const user = await insertPasswordUser();

      const results = await Promise.all(
        Array.from({ length: 5 }, () => signIn(user.email, { deviceId: LAPTOP })),
      );

      expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
      expect(await sessionRows(user.id)).toHaveLength(1);
    });
  });

  describe("refresh", () => {
    it("moves last_active_at, at most once per five minutes", async () => {
      const user = await insertPasswordUser();
      const signedIn = await signIn(user.email, { deviceId: LAPTOP });
      const [before] = await sessionRows(user.id);

      clock.advance(MINUTE);
      const early = await refresh(cookieValue(signedIn, "refreshToken")!, LAPTOP);
      expect((await sessionRows(user.id))[0]!.lastActiveAt).toEqual(before!.lastActiveAt);

      clock.advance(10 * MINUTE);
      await refresh(cookieValue(early, "refreshToken")!, LAPTOP);
      expect((await sessionRows(user.id))[0]!.lastActiveAt.getTime()).toBe(clock.now().getTime());
    });

    it("gives a family from before user sessions a session on its next refresh", async () => {
      const user = await insertPasswordUser();
      const legacy = await app.get(TokenService).issue(user.id, {
        method: "password",
        claims: { amr: ["pwd"] },
      });

      const res = await refresh(legacy.refreshToken, LAPTOP);

      expect(res.status).toBe(200);
      const rows = await sessionRows(user.id);
      expect(rows).toHaveLength(1);
      expect((await listSessions(res.body.accessToken)).body.data[0]).toMatchObject({
        id: rows[0]!.id,
        current: true,
      });
    });
  });

  describe("revoking", () => {
    it("DELETE /auth/sessions/:id kills that device's access token at once, and leaves the others", async () => {
      const user = await insertPasswordUser();
      const laptop = await signIn(user.email, { deviceId: LAPTOP });
      const phone = await signIn(user.email, { deviceId: PHONE });
      const laptopSession = (await listSessions(laptop.body.accessToken)).body.data.find(
        (s: { current: boolean }) => s.current,
      );

      const res = await http()
        .delete(`/auth/sessions/${laptopSession.id}`)
        .set(authHeader(phone.body.accessToken));

      expect(res.status).toBe(204);
      expect((await listSessions(laptop.body.accessToken)).status).toBe(401);
      expect((await refresh(cookieValue(laptop, "refreshToken")!, LAPTOP)).status).toBe(401);
      const remaining = await listSessions(phone.body.accessToken);
      expect(remaining.status).toBe(200);
      expect(remaining.body.data).toHaveLength(1);
      const [row] = (await sessionRows(user.id)).filter((r) => r.id === laptopSession.id);
      expect(row).toMatchObject({ revokedReason: "revoked-by-user" });
    });

    it("revoking the current session clears the refresh cookie", async () => {
      const user = await insertPasswordUser();
      const { tokens, sessionId } = await signInOnNewDevice(app, user.id);

      const res = await http()
        .delete(`/auth/sessions/${sessionId}`)
        .set(authHeader(tokens.accessToken));

      expect(res.status).toBe(204);
      expect(setCookies(res).find((c) => c.startsWith("refreshToken="))).toContain("Max-Age=0");
    });

    it("another user's session, or an unknown one, is a 404 and is not listed", async () => {
      const ada = await insertPasswordUser();
      const eve = await insertPasswordUser("eve@example.com");
      const adaSession = await signInOnNewDevice(app, ada.id);
      const eveSession = await signInOnNewDevice(app, eve.id);

      const listed = await listSessions(eveSession.tokens.accessToken);
      expect(listed.body.data.map((s: { id: string }) => s.id)).toEqual([eveSession.sessionId]);

      const foreign = await http()
        .delete(`/auth/sessions/${adaSession.sessionId}`)
        .set(authHeader(eveSession.tokens.accessToken));
      expect(foreign.status).toBe(404);
      const unknown = await http()
        .delete("/auth/sessions/00000000-0000-4000-8000-000000000000")
        .set(authHeader(eveSession.tokens.accessToken));
      expect(unknown.status).toBe(404);
      expect((await listSessions(adaSession.tokens.accessToken)).status).toBe(200);
    });

    it("revoke-others keeps only the current session", async () => {
      const user = await insertPasswordUser();
      const laptop = await signInOnNewDevice(app, user.id);
      const phone = await signInOnNewDevice(app, user.id);
      const tablet = await signInOnNewDevice(app, user.id);

      const res = await http()
        .post("/auth/sessions/revoke-others")
        .set(authHeader(tablet.tokens.accessToken));

      expect(res.status).toBe(204);
      expect((await listSessions(laptop.tokens.accessToken)).status).toBe(401);
      expect((await listSessions(phone.tokens.accessToken)).status).toBe(401);
      const remaining = await listSessions(tablet.tokens.accessToken);
      expect(remaining.body.data.map((s: { id: string }) => s.id)).toEqual([tablet.sessionId]);
    });

    it("sign-out ends the cookie's session and its access token", async () => {
      const user = await insertPasswordUser();
      const signedIn = await signIn(user.email, { deviceId: LAPTOP });

      const res = await http()
        .post("/auth/sign-out")
        .set("Cookie", `refreshToken=${cookieValue(signedIn, "refreshToken")}`);

      expect(res.status).toBe(204);
      expect((await listSessions(signedIn.body.accessToken)).status).toBe(401);
      expect((await sessionRows(user.id))[0]).toMatchObject({ revokedReason: "sign-out" });
    });

    it("sign-out-everywhere kills every device's access token at once", async () => {
      const user = await insertPasswordUser();
      const laptop = await signInOnNewDevice(app, user.id);
      const phone = await signInOnNewDevice(app, user.id);

      const res = await http()
        .post("/auth/sign-out-everywhere")
        .set(authHeader(laptop.tokens.accessToken));

      expect(res.status).toBe(204);
      expect((await listSessions(laptop.tokens.accessToken)).status).toBe(401);
      expect((await listSessions(phone.tokens.accessToken)).status).toBe(401);
    });

    it("a password change ends every other session, and its new token works", async () => {
      const user = await insertPasswordUser();
      const laptop = await signIn(user.email, { deviceId: LAPTOP });
      const phone = await signIn(user.email, { deviceId: PHONE });

      const res = await http()
        .post("/auth/password")
        .set(authHeader(laptop.body.accessToken))
        .set("X-Device-Id", LAPTOP)
        .send({ currentPassword: PASSWORD, newPassword: "a whole new passphrase" });

      expect(res.status).toBe(200);
      expect((await listSessions(laptop.body.accessToken)).status).toBe(401);
      expect((await listSessions(phone.body.accessToken)).status).toBe(401);
      const fresh = await listSessions(res.body.accessToken);
      expect(fresh.status).toBe(200);
      expect(fresh.body.data).toHaveLength(1);
      expect(fresh.body.data[0]).toMatchObject({ current: true });
    });

    it("reusing a spent refresh token ends its session", async () => {
      const user = await insertPasswordUser();
      const signedIn = await signIn(user.email, { deviceId: LAPTOP });
      const first = cookieValue(signedIn, "refreshToken")!;
      await refresh(first, LAPTOP);

      expect((await refresh(first, LAPTOP)).status).toBe(401);

      await expect
        .poll(async () => (await sessionRows(user.id))[0]?.revokedReason)
        .toBe("token-reuse");
      expect((await listSessions(signedIn.body.accessToken)).status).toBe(401);
    });

    it("a revoked session's refresh tokens stay revoked", async () => {
      const user = await insertPasswordUser();
      const { sessionId } = await signInOnNewDevice(app, user.id);

      await http()
        .post("/auth/sessions/revoke-others")
        .set(authHeader((await signInOnNewDevice(app, user.id)).tokens.accessToken));

      const tokens = await db.select().from(refreshTokens);
      const ofRevoked = tokens.filter((t) => t.claims?.sid === sessionId);
      expect(ofRevoked.length).toBeGreaterThan(0);
      expect(ofRevoked.every((t) => t.revoked)).toBe(true);
    });
  });

  describe("access", () => {
    it("unauthenticated requests are a 401", async () => {
      expect((await http().get("/auth/sessions")).status).toBe(401);
      expect((await http().post("/auth/sessions/revoke-others")).status).toBe(401);
    });

    it("an access token without a session claim is a 401", async () => {
      const user = await insertPasswordUser();
      const { accessToken } = await app.get(TokenService).issue(user.id, { method: "password" });

      expect((await listSessions(accessToken)).status).toBe(401);
    });
  });

  describe("pruning", () => {
    it("deletes expired sessions and long-revoked ones", async () => {
      const user = await insertPasswordUser();
      const expired = await signInOnNewDevice(app, user.id);
      const revokedLongAgo = await signInOnNewDevice(app, user.id);
      const live = await signInOnNewDevice(app, user.id);
      const now = clock.now();
      await db
        .update(userSessions)
        .set({ expiresAt: new Date(now.getTime() - MINUTE) })
        .where(eq(userSessions.id, expired.sessionId));
      await db
        .update(userSessions)
        .set({
          revokedAt: new Date(now.getTime() - 31 * 24 * 60 * MINUTE),
          revokedReason: "sign-out",
        })
        .where(eq(userSessions.id, revokedLongAgo.sessionId));

      const counts = await new AuthRepository(db).pruneExpired(now, 500);

      expect(counts.userSessions).toBe(2);
      expect((await sessionRows(user.id)).map((r) => r.id)).toEqual([live.sessionId]);
    });
  });
});

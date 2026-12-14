import { TokenService } from "@nestjs/authentication";
import type { INestApplication } from "@nestjs/common";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { users } from "@/modules/users/users.tables.js";
import { insertVerifiedUser } from "../../../../test/factories/users.js";
import { createAuthTestApp } from "../../../../test/helpers/auth-app.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";

const CSRF = { "X-Requested-With": "lanx" };

const setCookies = (res: request.Response): string[] =>
  ([] as string[]).concat(res.headers["set-cookie"] ?? []);

/** The refresh token value the response set, or `undefined`. */
const refreshCookieOf = (res: request.Response): string | undefined => {
  const cookie = setCookies(res).find((c) => c.startsWith("refreshToken="));
  return cookie?.split(";")[0]?.slice("refreshToken=".length);
};

const expectClearedCookie = (res: request.Response) => {
  const cookies = setCookies(res);
  expect(cookies).toHaveLength(1);
  const [pair, ...attributes] = (cookies[0] ?? "").split(/;\s*/);
  expect(pair).toBe("refreshToken=");
  expect(attributes).toEqual(
    expect.arrayContaining(["Max-Age=0", "Path=/api/v1/auth", "HttpOnly", "SameSite=Lax"]),
  );
};

/** `POST /auth/refresh`, `sign-out` and `sign-out-everywhere` (TRD §6) and §9 rows 5–7. */
describe("refresh and sign-out", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;

  beforeAll(async () => {
    db = connectTestDatabase();
    redis = connectTestRedis();
    ({ app } = await createAuthTestApp(db));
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

  /** A new refresh family for the user, as sign-in starts one. */
  const signedIn = async (userId: string): Promise<string> => {
    const { refreshToken } = await app.get(TokenService).issue(userId, { method: "password" });
    return refreshToken;
  };

  const refresh = (token?: string, headers: Record<string, string> = CSRF) => {
    const req = request(app.getHttpServer()).post("/auth/refresh").set(headers);
    return token ? req.set("Cookie", `refreshToken=${token}`) : req;
  };

  const signOut = (token?: string) => {
    const req = request(app.getHttpServer()).post("/auth/sign-out");
    return token ? req.set("Cookie", `refreshToken=${token}`) : req;
  };

  const signOutEverywhere = (accessToken: string, token?: string) => {
    const req = request(app.getHttpServer())
      .post("/auth/sign-out-everywhere")
      .set(authHeader(accessToken));
    return token ? req.set("Cookie", `refreshToken=${token}`) : req;
  };

  describe("POST /auth/refresh", () => {
    it("rotates: 200 with a new access token and cookie, and the old value then fails", async () => {
      const user = await insertVerifiedUser(db, { email: "ada@example.com", firstName: "Ada" });
      const first = await signedIn(user.id);

      const res = await refresh(first);

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        accessToken: expect.any(String),
        tokenType: "Bearer",
        expiresIn: 900,
        user: { id: user.id, email: "ada@example.com" },
      });
      const second = refreshCookieOf(res);
      expect(second).toBeTruthy();
      expect(second).not.toBe(first);
      expect(res.text).not.toContain(second);
      const [cookie = ""] = setCookies(res);
      expect(cookie).toContain("Max-Age=2592000");
      expect(cookie).toContain("Path=/api/v1/auth");

      const replay = await refresh(first);
      expect(replay.status).toBe(401);
      expect(replay.body).toMatchObject({ errorCode: "INVALID_TOKEN" });
    });

    it("revokes the family when a spent token is reused (§9 row 6)", async () => {
      const user = await insertVerifiedUser(db);
      const first = await signedIn(user.id);
      const second = refreshCookieOf(await refresh(first));

      const reused = await refresh(first);

      expect(reused.status).toBe(401);
      expect(reused.headers["content-type"]).toContain("application/problem+json");
      expect(reused.body).toMatchObject({ errorCode: "INVALID_TOKEN", statusCode: 401 });
      expectClearedCookie(reused);

      const newest = await refresh(second);
      expect(newest.status).toBe(401);
      expect(newest.body).toMatchObject({ errorCode: "INVALID_TOKEN" });
    });

    it("gives one of two concurrent refreshes with one token a pair, and revokes the family (§9 row 5)", async () => {
      const user = await insertVerifiedUser(db);
      const token = await signedIn(user.id);

      const responses = await Promise.all([refresh(token), refresh(token)]);

      const statuses = responses.map((r) => r.status).sort((a, b) => a - b);
      expect(statuses).toEqual([200, 401]);
      const loser = responses.find((r) => r.status === 401);
      expect(loser?.body).toMatchObject({ errorCode: "INVALID_TOKEN" });

      const winner = responses.find((r) => r.status === 200);
      const successor = await refresh(refreshCookieOf(winner!));
      expect(successor.status).toBe(401);
    });

    it("answers 401 INVALID_TOKEN for a deleted user", async () => {
      const user = await insertVerifiedUser(db);
      const token = await signedIn(user.id);
      await db.delete(users).where(eq(users.id, user.id));

      const res = await refresh(token);

      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({ errorCode: "INVALID_TOKEN" });
      expectClearedCookie(res);
    });

    it("answers 401 INVALID_TOKEN for an unknown token", async () => {
      const res = await refresh("not-a-real-token");

      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({ errorCode: "INVALID_TOKEN" });
      expectClearedCookie(res);
    });

    it("answers 403 AUTH_CSRF_HEADER_REQUIRED without the header, or with another value (§9 row 7)", async () => {
      const user = await insertVerifiedUser(db);
      const token = await signedIn(user.id);

      for (const headers of [{}, { "X-Requested-With": "XMLHttpRequest" }]) {
        const res = await refresh(token, headers);
        expect(res.status).toBe(403);
        expect(res.body).toMatchObject({ errorCode: "AUTH_CSRF_HEADER_REQUIRED", statusCode: 403 });
        expect(res.headers["set-cookie"]).toBeUndefined();
      }

      // The token was not spent.
      expect((await refresh(token)).status).toBe(200);
    });

    it("answers 401 UNAUTHORIZED without the cookie", async () => {
      const res = await refresh();

      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({ errorCode: "UNAUTHORIZED" });
    });
  });

  describe("POST /auth/sign-out", () => {
    it("answers 204, clears the cookie and revokes the family", async () => {
      const user = await insertVerifiedUser(db);
      const token = await signedIn(user.id);

      const res = await signOut(token);

      expect(res.status).toBe(204);
      expectClearedCookie(res);
      expect((await refresh(token)).status).toBe(401);
    });

    it("answers 204 without a cookie, or with an unknown token", async () => {
      for (const res of [await signOut(), await signOut("not-a-real-token")]) {
        expect(res.status).toBe(204);
        expectClearedCookie(res);
      }
    });

    it("leaves the user's other families alive", async () => {
      const user = await insertVerifiedUser(db);
      const laptop = await signedIn(user.id);
      const phone = await signedIn(user.id);

      await signOut(laptop);

      expect((await refresh(phone)).status).toBe(200);
    });
  });

  describe("POST /auth/sign-out-everywhere", () => {
    it("answers 204, clears the cookie and revokes every family of the user", async () => {
      const user = await insertVerifiedUser(db);
      const laptop = await signedIn(user.id);
      const phone = await signedIn(user.id);

      const res = await signOutEverywhere(await issueAccessToken(app, user.id), laptop);

      expect(res.status).toBe(204);
      expectClearedCookie(res);
      expect((await refresh(laptop)).status).toBe(401);
      expect((await refresh(phone)).status).toBe(401);
    });

    it("leaves another user's families alive", async () => {
      const ada = await insertVerifiedUser(db, { email: "ada@example.com" });
      const grace = await insertVerifiedUser(db, { email: "grace@example.com" });
      const adas = await signedIn(ada.id);
      const graces = await signedIn(grace.id);

      await signOutEverywhere(await issueAccessToken(app, ada.id));

      expect((await refresh(adas)).status).toBe(401);
      expect((await refresh(graces)).status).toBe(200);
    });

    it("answers 401 without a bearer token", async () => {
      const res = await request(app.getHttpServer()).post("/auth/sign-out-everywhere");

      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({ errorCode: "UNAUTHORIZED" });
    });
  });
});

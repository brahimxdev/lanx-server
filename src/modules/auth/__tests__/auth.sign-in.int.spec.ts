import { PasswordHasher } from "@nestjs/authentication";
import type { INestApplication } from "@nestjs/common";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { users } from "@/modules/users/users.tables.js";
import { TEST_AUTH_CONFIG } from "../../../../test/fakes/auth-config.js";
import { insertUser, insertVerifiedUser } from "../../../../test/factories/users.js";
import { createAuthTestApp } from "../../../../test/helpers/auth-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";

const PASSWORD = "correct horse battery";

const decodeJwtPayload = (jwt: string): Record<string, unknown> => {
  const [, payload] = jwt.split(".");
  return JSON.parse(Buffer.from(payload ?? "", "base64url").toString("utf8"));
};

/** The problem body without its per-request members. */
const stable = ({ requestId: _id, instance: _instance, ...rest }: Record<string, unknown>) => rest;

/** `POST /auth/sign-in` (TRD §6) and §9 rows 3 and 4. */
describe("POST /auth/sign-in", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let hasher: PasswordHasher;

  beforeAll(async () => {
    db = connectTestDatabase();
    redis = connectTestRedis();
    ({ app, hasher } = await createAuthTestApp(db));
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

  const signIn = (body: Record<string, unknown>, ip = "203.0.113.10") =>
    request(app.getHttpServer()).post("/auth/sign-in").set("X-Forwarded-For", ip).send(body);

  const insertPasswordUser = async (email = "ada@example.com", password = PASSWORD) =>
    insertVerifiedUser(db, {
      email,
      firstName: "Ada",
      lastName: "Lovelace",
      passwordHash: await hasher.hash(password),
    });

  describe("with the right credentials", () => {
    it("answers 200 with the token response", async () => {
      const user = await insertPasswordUser();

      const res = await signIn({ email: "Ada@Example.com", password: PASSWORD });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        accessToken: expect.any(String),
        tokenType: "Bearer",
        expiresIn: 900,
        user: {
          id: user.id,
          email: "ada@example.com",
          firstName: "Ada",
          lastName: "Lovelace",
          timezone: "UTC",
          emailVerified: true,
          emailVerifiedAt: user.emailVerifiedAt?.toISOString(),
          hasPassword: true,
          avatarUrl: null,
          avatarFileId: null,
          createdAt: user.createdAt.toISOString(),
        },
      });
      expect(res.text).not.toContain("passwordHash");
      expect(res.text).not.toContain("$scrypt$");
    });

    it("signs a JWT whose sub, iss, aud and exp are right", async () => {
      const user = await insertPasswordUser();

      const res = await signIn({ email: "ada@example.com", password: PASSWORD });

      const claims = decodeJwtPayload(res.body.accessToken);
      expect(claims).toMatchObject({
        sub: user.id,
        iss: TEST_AUTH_CONFIG.jwtIssuer,
        aud: TEST_AUTH_CONFIG.jwtAudience,
        amr: ["pwd"],
      });
      expect(Number(claims.exp) - Number(claims.iat)).toBe(900);
    });

    it("sets the refresh cookie with the TRD §6 attributes, and keeps it out of the body", async () => {
      await insertPasswordUser();

      const res = await signIn({ email: "ada@example.com", password: PASSWORD });

      const cookies = ([] as string[]).concat(res.headers["set-cookie"] ?? []);
      expect(cookies).toHaveLength(1);
      const [cookie = ""] = cookies;
      const [pair, ...attributes] = cookie.split(/;\s*/);
      const token = pair?.replace(/^refreshToken=/, "") ?? "";

      expect(pair).toMatch(/^refreshToken=.+/);
      expect(attributes).toEqual(
        expect.arrayContaining([
          "Max-Age=2592000",
          "Path=/api/v1/auth",
          "HttpOnly",
          "Secure",
          "SameSite=Lax",
        ]),
      );
      expect(attributes.some((a) => /^domain=/i.test(a))).toBe(false);
      expect(res.text).not.toContain(token);
    });
  });

  describe("with wrong credentials", () => {
    it("answers an identical 401 INVALID_CREDENTIALS for a wrong password, an unknown email and an account without a password", async () => {
      await insertPasswordUser("ada@example.com");
      await insertUser(db, { email: "google-only@example.com", passwordHash: null });

      const responses = [
        await signIn({ email: "ada@example.com", password: "wrong password" }, "203.0.113.1"),
        await signIn({ email: "nobody@example.com", password: PASSWORD }, "203.0.113.2"),
        await signIn({ email: "google-only@example.com", password: PASSWORD }, "203.0.113.3"),
      ];

      for (const res of responses) {
        expect(res.status).toBe(401);
        expect(res.headers["content-type"]).toContain("application/problem+json");
        expect(res.body).toMatchObject({ errorCode: "INVALID_CREDENTIALS", statusCode: 401 });
        expect(res.headers["set-cookie"]).toBeUndefined();
      }
      const [first, ...rest] = responses.map((res) => stable(res.body));
      for (const body of rest) expect(body).toEqual(first);
    });

    it("answers 422 for a malformed body", async () => {
      const res = await signIn({ email: "ada@example.com" });

      expect(res.status).toBe(422);
      expect(res.body).toMatchObject({ errorCode: "VALIDATION_FAILED" });
    });
  });

  it("rehashes a password stored with weaker parameters", async () => {
    const weak = new PasswordHasher({ logN: 10 });
    const user = await insertVerifiedUser(db, {
      email: "ada@example.com",
      passwordHash: await weak.hash(PASSWORD),
    });
    expect(hasher.needsRehash(user.passwordHash ?? "")).toBe(true);

    const res = await signIn({ email: "ada@example.com", password: PASSWORD });

    expect(res.status).toBe(200);
    const [after] = await db.select().from(users).where(eq(users.id, user.id));
    expect(after?.passwordHash).not.toBe(user.passwordHash);
    expect(hasher.needsRehash(after?.passwordHash ?? "")).toBe(false);
    expect(await hasher.verify(PASSWORD, after?.passwordHash)).toBe(true);
  });

  describe("brute force (§9 row 4)", () => {
    it("refuses the 6th wrong sign-in for one email and IP in 15 minutes", async () => {
      await insertPasswordUser();
      const attempt = () => signIn({ email: "ada@example.com", password: "wrong password" });

      for (let i = 0; i < 5; i++) expect((await attempt()).status).toBe(401);

      const refused = await attempt();
      expect(refused.status).toBe(429);
      expect(refused.body).toMatchObject({ errorCode: "TOO_MANY_REQUESTS", statusCode: 429 });
      expect(Number(refused.headers["retry-after"])).toBeGreaterThan(0);
    });

    it("counts per email+IP: another IP, or another email, is still allowed", async () => {
      await insertPasswordUser();
      for (let i = 0; i < 5; i++) {
        await signIn({ email: "ada@example.com", password: "wrong password" }, "203.0.113.10");
      }

      const otherIp = await signIn(
        { email: "ada@example.com", password: PASSWORD },
        "203.0.113.11",
      );
      const otherEmail = await signIn(
        { email: "grace@example.com", password: PASSWORD },
        "203.0.113.10",
      );

      expect(otherIp.status).toBe(200);
      expect(otherEmail.status).toBe(401);
    });
  });
});

import { TokenService } from "@nestjs/authentication";
import type { INestApplication } from "@nestjs/common";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertUser } from "../../../../test/factories/users.js";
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
const OLD_PASSWORD = "correct horse battery";
const NEW_PASSWORD = "a brand new passphrase";

const refreshCookieOf = (res: request.Response): string | undefined => {
  const cookies = ([] as string[]).concat(res.headers["set-cookie"] ?? []);
  const cookie = cookies.find((c) => c.startsWith("refreshToken="));
  return cookie?.split(";")[0]?.slice("refreshToken=".length);
};

/** `POST /auth/password` (TRD §6), §9 rows 12 and 31. */
describe("Change password", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let hash: (password: string) => Promise<string>;

  beforeAll(async () => {
    db = connectTestDatabase();
    redis = connectTestRedis();
    const created = await createAuthTestApp(db);
    app = created.app;
    hash = (password) => created.hasher.hash(password);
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

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  const userWithPassword = async (email = "ada@example.com"): Promise<UserRow> =>
    insertUser(db, { email, firstName: "Ada", passwordHash: await hash(OLD_PASSWORD) });

  /** A new refresh family for the user, as a sign-in on another device starts one. */
  const otherDevice = async (userId: string): Promise<string> =>
    (await app.get(TokenService).issue(userId, { method: "password" })).refreshToken;

  const changePassword = async (
    user: UserRow,
    body: Record<string, unknown> = { currentPassword: OLD_PASSWORD, newPassword: NEW_PASSWORD },
  ) =>
    http()
      .post("/auth/password")
      .set(authHeader(await issueAccessToken(app, user.id)))
      .send(body);

  const signIn = (email: string, password: string) =>
    http().post("/auth/sign-in").send({ email, password });

  const refresh = (token: string) =>
    http().post("/auth/refresh").set(CSRF).set("Cookie", `refreshToken=${token}`);

  it("answers 200 with new tokens and a refresh cookie; the new password signs in", async () => {
    const user = await userWithPassword();

    const res = await changePassword(user);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      accessToken: expect.any(String) as string,
      tokenType: "Bearer",
      expiresIn: 900,
      user: { id: user.id, email: "ada@example.com", hasPassword: true },
    });
    expect(JSON.stringify(res.body)).not.toContain("passwordHash");
    const cookie = refreshCookieOf(res);
    expect(cookie).toBeDefined();
    expect((await refresh(cookie ?? "")).status).toBe(200);

    expect((await signIn("ada@example.com", NEW_PASSWORD)).status).toBe(200);
    expectProblem(await signIn("ada@example.com", OLD_PASSWORD), "INVALID_CREDENTIALS", 401);
  });

  it("signs out every other device (row 12)", async () => {
    const user = await userWithPassword();
    const laptop = await otherDevice(user.id);
    const phone = await otherDevice(user.id);

    expect((await changePassword(user)).status).toBe(200);

    expectProblem(await refresh(laptop), "INVALID_TOKEN", 401);
    expectProblem(await refresh(phone), "INVALID_TOKEN", 401);
  });

  it("leaves another user's families alone (ownership isolation)", async () => {
    const ada = await userWithPassword();
    const grace = await userWithPassword("grace@example.com");
    const graces = await otherDevice(grace.id);

    expect((await changePassword(ada)).status).toBe(200);

    expect((await refresh(graces)).status).toBe(200);
    expect((await signIn("grace@example.com", OLD_PASSWORD)).status).toBe(200);
  });

  it("refuses a wrong current password with 401 INVALID_CREDENTIALS and changes nothing", async () => {
    const user = await userWithPassword();
    const laptop = await otherDevice(user.id);

    const res = await changePassword(user, {
      currentPassword: "not my password",
      newPassword: NEW_PASSWORD,
    });

    expectProblem(res, "INVALID_CREDENTIALS", 401);
    expect((await signIn("ada@example.com", OLD_PASSWORD)).status).toBe(200);
    expect((await refresh(laptop)).status).toBe(200);
  });

  it("refuses a provider-only account with 409 AUTH_PASSWORD_NOT_SET (row 31)", async () => {
    const user = await insertUser(db, { email: "grace@example.com", passwordHash: null });

    const res = await changePassword(user, {
      currentPassword: "anything",
      newPassword: NEW_PASSWORD,
    });

    expectProblem(res, "AUTH_PASSWORD_NOT_SET", 409);
  });

  it("refuses a new password outside the policy with 422", async () => {
    const user = await userWithPassword();

    const res = await changePassword(user, { currentPassword: OLD_PASSWORD, newPassword: "short" });

    expectProblem(res, "VALIDATION_FAILED", 422);
  });

  it("needs a bearer token: 401 UNAUTHORIZED without one", async () => {
    const res = await http()
      .post("/auth/password")
      .send({ currentPassword: OLD_PASSWORD, newPassword: NEW_PASSWORD });

    expectProblem(res, "UNAUTHORIZED", 401);
  });

  it("answers 429 on the 11th attempt within 15 minutes (current-password guessing)", async () => {
    const user = await userWithPassword();
    const wrong = { currentPassword: "not my password", newPassword: NEW_PASSWORD };
    for (let i = 0; i < 10; i++) {
      expect((await changePassword(user, wrong)).status).toBe(401);
    }

    expectProblem(await changePassword(user, wrong), "TOO_MANY_REQUESTS", 429);
  });
});

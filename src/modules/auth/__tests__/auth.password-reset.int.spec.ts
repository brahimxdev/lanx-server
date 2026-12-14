import { AuthenticationEvents, TokenService } from "@nestjs/authentication";
import type { INestApplication } from "@nestjs/common";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import { filter, firstValueFrom } from "rxjs";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MailQueue } from "@/core/mail/mail.queue.js";
import { emailTokens } from "@/modules/auth/auth.tables.js";
import { type UserRow, users } from "@/modules/users/users.tables.js";
import { insertUser } from "../../../../test/factories/users.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
import type { FakeQueueProducer } from "../../../../test/fakes/queue-producer.js";
import { createAuthTestApp } from "../../../../test/helpers/auth-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";

const NOW = new Date("2026-12-13T10:05:00.000Z");
const RESET_PAGE = "http://localhost:3001/reset-password";
const MINUTE_MS = 60 * 1000;
const CSRF = { "X-Requested-With": "lanx" };
const OLD_PASSWORD = "correct horse battery";
const NEW_PASSWORD = "a brand new passphrase";

interface PasswordResetJobData {
  to: string;
  url: string;
}

/**
 * `POST /auth/password-reset/request` and `/confirm` (TRD §6), §9 rows 3, 10, 11. The package
 * looks the account up after the response, so the tests wait for its `password-reset-requested`
 * event before checking what was enqueued.
 */
describe("Password reset", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let mail: FakeQueueProducer<MailQueue>;
  let clock: FakeClock;
  let hash: (password: string) => Promise<string>;

  beforeAll(async () => {
    db = connectTestDatabase();
    redis = connectTestRedis();
    const created = await createAuthTestApp(db);
    ({ app, mailProducer: mail, clock } = created);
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
    mail.jobs.clear();
    mail.failWith = undefined;
    clock.set(NOW);
  });

  const http = () => request(app.getHttpServer());

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  const resetJobs = () =>
    mail.jobsNamed("send-password-reset").map(({ data }) => data as PasswordResetJobData);

  /** Resolves once the package has looked `email` up, whether or not it found an account. */
  const lookedUp = (email: string) =>
    firstValueFrom(
      app
        .get(AuthenticationEvents)
        .events$.pipe(
          filter((event) => event.type === "password-reset-requested" && event.email === email),
        ),
    );

  /** Requests a reset and waits for the package's lookup of the normalised email to finish. */
  const requestReset = async (email: string) => {
    const done = lookedUp(email.trim().toLowerCase().normalize("NFC"));
    const res = await http().post("/auth/password-reset/request").send({ email });
    if (res.status === 202) await done;
    // `send()` runs right after the event; let it finish.
    await new Promise((resolve) => setImmediate(resolve));
    return res;
  };

  const tokenSentTo = async (to: string): Promise<string> => {
    await vi.waitFor(() => expect(resetJobs().some((data) => data.to === to)).toBe(true));
    const job = resetJobs()
      .filter((data) => data.to === to)
      .at(-1);
    const token = job && new URL(job.url).searchParams.get("token");
    if (!token) throw new Error(`No reset link for ${to}`);
    return token;
  };

  const confirm = (token: string, password = NEW_PASSWORD) =>
    http().post("/auth/password-reset/confirm").send({ token, password });

  const signIn = (email: string, password: string) =>
    http().post("/auth/sign-in").send({ email, password });

  const refresh = (token: string) =>
    http().post("/auth/refresh").set(CSRF).set("Cookie", `refreshToken=${token}`);

  const userWithPassword = (email = "ada@example.com"): Promise<UserRow> =>
    hash(OLD_PASSWORD).then((passwordHash) =>
      insertUser(db, { email, firstName: "Ada", passwordHash }),
    );

  const reload = async (id: string): Promise<UserRow> => {
    const [row] = await db.select().from(users).where(eq(users.id, id));
    if (!row) throw new Error(`No user ${id}`);
    return row;
  };

  const SENT = { status: "sent_if_exists", detail: expect.any(String) as string };

  describe("POST /auth/password-reset/request", () => {
    it("mails a link to an account with a password: 202, send-password-reset keyed by the link", async () => {
      await userWithPassword();

      const res = await requestReset("ada@example.com");

      expect(res.status).toBe(202);
      expect(res.body).toEqual(SENT);
      const token = await tokenSentTo("ada@example.com");
      const [job] = resetJobs();
      expect(job?.url).toMatch(new RegExp(`^${RESET_PAGE}\\?token=[A-Za-z0-9_-]{43}$`));

      const [jobId] = [...mail.jobs].find(([, j]) => j.name === "send-password-reset") ?? [];
      expect(jobId).toMatch(/^send-password-reset-[0-9a-f]{32}$/);
      expect(jobId).not.toContain(token);
    });

    it("answers an unknown email identically and enqueues nothing", async () => {
      const res = await requestReset("nobody@example.com");

      expect(res.status).toBe(202);
      expect(res.body).toEqual(SENT);
      expect(resetJobs()).toEqual([]);
      expect(await db.select().from(emailTokens)).toEqual([]);
    });

    it("answers a provider-only account identically and enqueues nothing", async () => {
      await insertUser(db, { email: "grace@example.com", passwordHash: null });

      const res = await requestReset("grace@example.com");

      expect(res.status).toBe(202);
      expect(res.body).toEqual(SENT);
      expect(resetJobs()).toEqual([]);
      expect(await db.select().from(emailTokens)).toEqual([]);
    });

    it("mails the stored address, whatever case was typed", async () => {
      await userWithPassword();

      await requestReset("  ADA@Example.com ");

      await tokenSentTo("ada@example.com");
    });

    it("still answers 202 when the jobs queue is down", async () => {
      await userWithPassword();
      mail.failWith = new Error("jobs Redis unavailable");

      const res = await requestReset("ada@example.com");

      expect(res.status).toBe(202);
      expect(res.body).toEqual(SENT);
    });

    it("answers 429 on the 4th request for one email within 15 minutes", async () => {
      for (let i = 0; i < 3; i++) {
        expect((await requestReset("ada@example.com")).status).toBe(202);
      }

      const fourth = await http()
        .post("/auth/password-reset/request")
        .send({ email: "ada@example.com" });

      expectProblem(fourth, "TOO_MANY_REQUESTS", 429);
    });

    it("refuses an invalid email with 422", async () => {
      const res = await http().post("/auth/password-reset/request").send({ email: "ada" });

      expectProblem(res, "VALIDATION_FAILED", 422);
    });
  });

  describe("POST /auth/password-reset/confirm", () => {
    it("sets the new password: 204, the new one signs in and the old one doesn't", async () => {
      await userWithPassword();
      await requestReset("ada@example.com");

      const res = await confirm(await tokenSentTo("ada@example.com"));

      expect(res.status).toBe(204);
      expect((await signIn("ada@example.com", NEW_PASSWORD)).status).toBe(200);
      expectProblem(await signIn("ada@example.com", OLD_PASSWORD), "INVALID_CREDENTIALS", 401);
    });

    it("revokes every refresh family of the user (row 11)", async () => {
      const user = await userWithPassword();
      const tokens = app.get(TokenService);
      const laptop = (await tokens.issue(user.id, { method: "password" })).refreshToken;
      const phone = (await tokens.issue(user.id, { method: "password" })).refreshToken;
      await requestReset("ada@example.com");

      await confirm(await tokenSentTo("ada@example.com"));

      expectProblem(await refresh(laptop), "INVALID_TOKEN", 401);
      expectProblem(await refresh(phone), "INVALID_TOKEN", 401);
    });

    it("leaves another user's families alone", async () => {
      await userWithPassword();
      const grace = await userWithPassword("grace@example.com");
      const graces = (await app.get(TokenService).issue(grace.id, { method: "password" }))
        .refreshToken;
      await requestReset("ada@example.com");

      await confirm(await tokenSentTo("ada@example.com"));

      expect((await refresh(graces)).status).toBe(200);
    });

    it("marks the email verified: the link reached the address", async () => {
      const user = await userWithPassword();
      expect(user.emailVerifiedAt).toBeNull();
      await requestReset("ada@example.com");

      await confirm(await tokenSentTo("ada@example.com"));

      expect((await reload(user.id)).emailVerifiedAt).toEqual(NOW);
    });

    it("refuses the same link twice with 400 AUTH_LINK_INVALID (row 10)", async () => {
      await userWithPassword();
      await requestReset("ada@example.com");
      const token = await tokenSentTo("ada@example.com");
      expect((await confirm(token)).status).toBe(204);

      expectProblem(await confirm(token, "yet another passphrase"), "AUTH_LINK_INVALID", 400);
      expect((await signIn("ada@example.com", NEW_PASSWORD)).status).toBe(200);
    });

    it("refuses a link after 30 minutes with 400 AUTH_LINK_INVALID", async () => {
      await userWithPassword();
      await requestReset("ada@example.com");
      const token = await tokenSentTo("ada@example.com");

      clock.advance(30 * MINUTE_MS + 1000);

      expectProblem(await confirm(token), "AUTH_LINK_INVALID", 400);
      expect((await signIn("ada@example.com", OLD_PASSWORD)).status).toBe(200);
    });

    it("still accepts a link just inside 30 minutes", async () => {
      await userWithPassword();
      await requestReset("ada@example.com");
      const token = await tokenSentTo("ada@example.com");

      clock.advance(30 * MINUTE_MS - 1000);

      expect((await confirm(token)).status).toBe(204);
    });

    it("refuses a link issued before a later password change", async () => {
      const user = await userWithPassword();
      await requestReset("ada@example.com");
      const token = await tokenSentTo("ada@example.com");
      await db
        .update(users)
        .set({ passwordHash: await hash("changed elsewhere meanwhile") })
        .where(eq(users.id, user.id));

      expectProblem(await confirm(token), "AUTH_LINK_INVALID", 400);
    });

    it("refuses an unknown token with 400 AUTH_LINK_INVALID", async () => {
      expectProblem(await confirm("A".repeat(43)), "AUTH_LINK_INVALID", 400);
    });

    it("refuses a password outside the policy with 422, and the link still works", async () => {
      await userWithPassword();
      await requestReset("ada@example.com");
      const token = await tokenSentTo("ada@example.com");

      expectProblem(await confirm(token, "short"), "VALIDATION_FAILED", 422);
      expect((await confirm(token)).status).toBe(204);
    });
  });
});

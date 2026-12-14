import { Authenticate } from "@nestjs/authentication";
import { Controller, Get, type INestApplication } from "@nestjs/common";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CurrentOwner } from "@/core/http/index.js";
import type { MailQueue } from "@/core/mail/mail.queue.js";
import { QueueUnavailableError } from "@/core/queues/index.js";
import { emailTokens } from "@/modules/auth/auth.tables.js";
import { type UserRow, users } from "@/modules/users/users.tables.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
import type { FakeQueueProducer } from "../../../../test/fakes/queue-producer.js";
import { insertUser, insertVerifiedUser } from "../../../../test/factories/users.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import { createAuthTestApp } from "../../../../test/helpers/auth-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";

const HOUR_MS = 60 * 60 * 1000;
const NOW = new Date("2026-12-13T10:05:00.000Z");
const VERIFY_PAGE = "http://localhost:3001/verify-email";

interface VerifyEmailJobData {
  to: string;
  name: string;
  url: string;
}

/** A route later features guard with `verifiedEmail` (TRD §15). */
@Controller("probe")
class VerifiedEmailProbeController {
  @Authenticate({ verifiedEmail: true })
  @Get("verified")
  verified(@CurrentOwner() ownerId: string) {
    return { ownerId };
  }
}

/** `POST /auth/email/verify` and `POST /auth/email/verification` (TRD §6), §9 rows 9, 10, 23. */
describe("Email verification", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let mail: FakeQueueProducer<MailQueue>;
  let clock: FakeClock;

  beforeAll(async () => {
    db = connectTestDatabase();
    redis = connectTestRedis();
    ({
      app,
      mailProducer: mail,
      clock,
    } = await createAuthTestApp(db, { controllers: [VerifiedEmailProbeController] }));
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

  const verifyJobs = () =>
    mail.jobsNamed("send-verify-email").map(({ data }) => data as VerifyEmailJobData);

  /** The token from the newest link mailed to `to`, as the web app reads it from the page URL. */
  const tokenSentTo = (to: string): string => {
    const job = verifyJobs()
      .filter((data) => data.to === to)
      .at(-1);
    if (!job) throw new Error(`No send-verify-email job for ${to}`);
    return tokenOf(job.url);
  };

  const tokenOf = (url: string): string => {
    const token = new URL(url).searchParams.get("token");
    if (!token) throw new Error("The link has no token");
    return token;
  };

  const userWithEmail = async (email: string): Promise<UserRow> => {
    const [row] = await db.select().from(users).where(eq(users.email, email));
    if (!row) throw new Error(`No user with ${email}`);
    return row;
  };

  const verify = (token: string) => http().post("/auth/email/verify").send({ token });

  const resend = (user: UserRow) =>
    issueAccessToken(app, user.id).then((token) =>
      http().post("/auth/email/verification").set(authHeader(token)),
    );

  const signUp = (email = "ada@example.com") =>
    http()
      .post("/auth/sign-up")
      .send({ email, password: "correct horse battery", firstName: "Ada", lastName: "Lovelace" });

  describe("sign-up", () => {
    it("enqueues send-verify-email with a link to the web app's verify page, keyed by the link", async () => {
      expect((await signUp()).status).toBe(202);

      const [job] = verifyJobs();
      expect(job).toMatchObject({ to: "ada@example.com", name: "Ada" });
      expect(job?.url).toMatch(new RegExp(`^${VERIFY_PAGE}\\?token=[A-Za-z0-9_-]{43}$`));

      const [jobId] = [...mail.jobs].find(([, j]) => j.name === "send-verify-email") ?? [];
      expect(jobId).toMatch(/^send-verify-email-[0-9a-f]{32}$/);
      expect(jobId).not.toContain(tokenSentTo("ada@example.com"));
    });

    it("stores only the token's hash", async () => {
      await signUp();
      const token = tokenSentTo("ada@example.com");

      const rows = await db.select().from(emailTokens);
      expect(rows).toHaveLength(1);
      expect(JSON.stringify(rows)).not.toContain(token);
    });
  });

  describe("POST /auth/email/verify", () => {
    it("verifies with the mailed token: 200 with the user, email_verified_at = now", async () => {
      await signUp();
      const token = tokenSentTo("ada@example.com");

      const res = await verify(token);

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        email: "ada@example.com",
        emailVerified: true,
        emailVerifiedAt: NOW.toISOString(),
      });
      const [user] = await db.select().from(users).where(eq(users.email, "ada@example.com"));
      expect(user?.emailVerifiedAt).toEqual(NOW);
    });

    it("refuses the same token again with 400 AUTH_LINK_INVALID (§9 row 10: reused)", async () => {
      await signUp();
      const token = tokenSentTo("ada@example.com");
      expect((await verify(token)).status).toBe(200);

      expectProblem(await verify(token), "AUTH_LINK_INVALID", 400);
    });

    it("refuses a token past its 24 h (§9 row 10: expired)", async () => {
      await signUp();
      const token = tokenSentTo("ada@example.com");

      clock.advance(24 * HOUR_MS + 1);

      expectProblem(await verify(token), "AUTH_LINK_INVALID", 400);
      const [user] = await db.select().from(users).where(eq(users.email, "ada@example.com"));
      expect(user?.emailVerifiedAt).toBeNull();
    });

    it("accepts a token just inside its 24 h", async () => {
      await signUp();
      const token = tokenSentTo("ada@example.com");

      clock.advance(24 * HOUR_MS - 1000);

      expect((await verify(token)).status).toBe(200);
    });

    it("refuses a token issued for the user's old email (§9 row 10: fingerprint)", async () => {
      await signUp();
      const token = tokenSentTo("ada@example.com");
      await db
        .update(users)
        .set({ email: "new@example.com" })
        .where(eq(users.email, "ada@example.com"));

      expectProblem(await verify(token), "AUTH_LINK_INVALID", 400);
      const [user] = await db.select().from(users).where(eq(users.email, "new@example.com"));
      expect(user?.emailVerifiedAt).toBeNull();
    });

    it.each([
      ["a guessed token", "A".repeat(43)],
      ["a malformed token", "not a token!"],
    ])("refuses %s (§9 row 10: guessed)", async (_case, token) => {
      expectProblem(await verify(token), "AUTH_LINK_INVALID", 400);
    });

    it("answers 422 for a missing or oversize token", async () => {
      expectProblem(await http().post("/auth/email/verify").send({}), "VALIDATION_FAILED", 422);
      expectProblem(await verify("x".repeat(201)), "VALIDATION_FAILED", 422);
    });

    it("verifies only the user the token was issued to (ownership)", async () => {
      await signUp("ada@example.com");
      await signUp("bob@example.com");

      const res = await verify(tokenSentTo("ada@example.com"));

      expect(res.status).toBe(200);
      expect(res.body.email).toBe("ada@example.com");
      const [bob] = await db.select().from(users).where(eq(users.email, "bob@example.com"));
      expect(bob?.emailVerifiedAt).toBeNull();
    });

    it("answers 200 to a still-valid link on an account verified meanwhile (§9 row 9)", async () => {
      await signUp();
      const user = await userWithEmail("ada@example.com");
      const token = tokenSentTo("ada@example.com");
      // Verified another way (a password reset, 02-11) while the link is still live.
      const earlier = new Date(NOW.getTime() - HOUR_MS);
      await db.update(users).set({ emailVerifiedAt: earlier }).where(eq(users.id, user.id));

      const res = await verify(token);

      expect(res.status).toBe(200);
      expect(res.body.emailVerifiedAt).toBe(earlier.toISOString());
      expectProblem(await verify(token), "AUTH_LINK_INVALID", 400);
    });

    it("spends the user's other links once one verifies", async () => {
      await signUp();
      const user = await userWithEmail("ada@example.com");
      expect((await resend(user)).status).toBe(202);
      const [first = "", second = ""] = verifyJobs().map(({ url }) => tokenOf(url));

      expect((await verify(second)).status).toBe(200);

      expectProblem(await verify(first), "AUTH_LINK_INVALID", 400);
    });
  });

  describe("POST /auth/email/verification", () => {
    it("mails a new, working link to an unverified owner: 202", async () => {
      const user = await insertUser(db, { email: "ada@example.com", firstName: "Ada" });

      const res = await resend(user);

      expect(res.status).toBe(202);
      expect(res.body).toEqual({
        status: "verification_sent",
        detail: "Check your email for a new verification link.",
      });
      expect(verifyJobs()).toEqual([
        {
          to: "ada@example.com",
          name: "Ada",
          url: expect.stringMatching(`^${VERIFY_PAGE}\\?token=`),
        },
      ]);
      expect((await verify(tokenSentTo("ada@example.com"))).status).toBe(200);
    });

    it("answers 409 AUTH_EMAIL_ALREADY_VERIFIED once verified, and mails nothing", async () => {
      const user = await insertVerifiedUser(db);

      expectProblem(await resend(user), "AUTH_EMAIL_ALREADY_VERIFIED", 409);
      expect(verifyJobs()).toHaveLength(0);
    });

    it("answers 429 on the 4th resend within 15 minutes", async () => {
      const user = await insertUser(db);

      for (let i = 0; i < 3; i++) expect((await resend(user)).status).toBe(202);

      const fourth = await resend(user);
      expectProblem(fourth, "TOO_MANY_REQUESTS", 429);
      expect(fourth.headers["retry-after"]).toBeDefined();
      expect(verifyJobs()).toHaveLength(3);
    });

    it("needs a bearer token", async () => {
      expectProblem(await http().post("/auth/email/verification"), "UNAUTHORIZED", 401);
    });

    describe("when the jobs Redis is down (§9 row 23)", () => {
      beforeEach(() => {
        mail.failWith = new QueueUnavailableError("mail");
      });

      it("answers 503 to a resend", async () => {
        const user = await insertUser(db);

        expectProblem(await resend(user), "SERVICE_UNAVAILABLE", 503);
      });

      it("still answers 202 to sign-up, and the account exists unverified", async () => {
        expect((await signUp()).status).toBe(202);

        const [user] = await db.select().from(users).where(eq(users.email, "ada@example.com"));
        expect(user?.emailVerifiedAt).toBeNull();
      });
    });
  });

  describe("@Authenticate({ verifiedEmail: true })", () => {
    it("answers 403 EMAIL_NOT_VERIFIED before verification, and 200 after", async () => {
      await signUp();
      const user = await userWithEmail("ada@example.com");
      const token = await issueAccessToken(app, user.id);

      expectProblem(
        await http().get("/probe/verified").set(authHeader(token)),
        "EMAIL_NOT_VERIFIED",
        403,
      );

      expect((await verify(tokenSentTo("ada@example.com"))).status).toBe(200);

      const after = await http().get("/probe/verified").set(authHeader(token));
      expect(after.status).toBe(200);
      expect(after.body).toEqual({ ownerId: user.id });
    });
  });
});

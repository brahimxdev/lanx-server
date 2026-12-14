import type { INestApplication } from "@nestjs/common";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { MailQueue } from "@/core/mail/mail.queue.js";
import { QueueUnavailableError } from "@/core/queues/index.js";
import { users } from "@/modules/users/users.tables.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
import type { FakeQueueProducer } from "../../../../test/fakes/queue-producer.js";
import { insertUser } from "../../../../test/factories/users.js";
import { createAuthTestApp } from "../../../../test/helpers/auth-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";

const HOUR_MS = 60 * 60 * 1000;
const ACCEPTED = { status: "pending_verification", detail: "Check your email to continue." };

const signUpBody = (overrides: Record<string, unknown> = {}) => ({
  email: "ada@example.com",
  password: "correct horse battery",
  firstName: "Ada",
  lastName: "Lovelace",
  timezone: "Europe/London",
  ...overrides,
});

/** `POST /auth/sign-up` (TRD §6) and §9 rows 1, 2, 3, 9 and 23. */
describe("POST /auth/sign-up", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let mail: FakeQueueProducer<MailQueue>;
  let clock: FakeClock;

  beforeAll(async () => {
    db = connectTestDatabase();
    redis = connectTestRedis();
    ({ app, mailProducer: mail, clock } = await createAuthTestApp(db));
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
    clock.set(new Date("2026-12-13T10:05:00.000Z"));
  });

  const signUp = (body: Record<string, unknown> = signUpBody()) =>
    request(app.getHttpServer()).post("/auth/sign-up").send(body);

  const usersWithEmail = (email: string) => db.select().from(users).where(eq(users.email, email));

  describe("with a new email", () => {
    it("answers 202, stores an unverified user with a scrypt hash, and enqueues send-welcome", async () => {
      const res = await signUp();

      expect(res.status).toBe(202);
      expect(res.body).toEqual(ACCEPTED);

      const [user] = await usersWithEmail("ada@example.com");
      expect(user).toMatchObject({
        firstName: "Ada",
        lastName: "Lovelace",
        timezone: "Europe/London",
        emailVerifiedAt: null,
      });
      expect(user?.passwordHash).toMatch(/^\$scrypt\$/);
      expect(user?.passwordHash).not.toContain("correct horse battery");

      expect(mail.jobs.get(`send-welcome-${user?.id}`)).toEqual({
        name: "send-welcome",
        data: { to: "ada@example.com", name: "Ada" },
      });
      expect(mail.jobsNamed("send-account-exists")).toHaveLength(0);
    });

    it("stores the normalised email, and UTC when no timezone is given", async () => {
      const res = await signUp(signUpBody({ email: "  Ada@Example.COM ", timezone: undefined }));

      expect(res.status).toBe(202);
      const [user] = await usersWithEmail("ada@example.com");
      expect(user?.email).toBe("ada@example.com");
      expect(user?.timezone).toBe("UTC");
    });
  });

  describe("with an existing email", () => {
    it("answers byte-for-byte as for a new one (§9 row 3)", async () => {
      const fresh = await signUp(signUpBody({ email: "new@example.com" }));
      const taken = await signUp(signUpBody({ email: "new@example.com" }));

      expect(taken.status).toBe(fresh.status);
      expect(taken.headers["content-type"]).toBe(fresh.headers["content-type"]);
      expect(taken.text).toBe(fresh.text);
    });

    it("leaves the account unchanged and enqueues send-account-exists, whatever the case", async () => {
      const existing = await insertUser(db, {
        email: "ada@example.com",
        firstName: "Original",
        passwordHash: "$scrypt$ln=12,r=8,p=1$original$hash",
      });

      const res = await signUp(signUpBody({ email: "ADA@Example.com", firstName: "Impostor" }));

      expect(res.status).toBe(202);
      expect(res.body).toEqual(ACCEPTED);
      const rows = await usersWithEmail("ada@example.com");
      expect(rows).toEqual([existing]);

      expect(mail.jobsNamed("send-account-exists")).toEqual([
        { name: "send-account-exists", data: { to: "ada@example.com" } },
      ]);
      expect(mail.jobsNamed("send-welcome")).toHaveLength(0);
    });

    it("keys send-account-exists per account per UTC hour", async () => {
      const existing = await insertUser(db, { email: "ada@example.com" });

      await signUp();
      clock.advance(50 * 60 * 1000); // 10:55, same hour
      await signUp();
      expect([...mail.jobs.keys()]).toEqual([`send-account-exists-${existing.id}-2026121310`]);

      clock.advance(HOUR_MS); // 11:55
      await signUp();
      expect([...mail.jobs.keys()]).toEqual([
        `send-account-exists-${existing.id}-2026121310`,
        `send-account-exists-${existing.id}-2026121311`,
      ]);
    });
  });

  it("gives one user and two 202s for concurrent sign-ups with one email (§9 row 2)", async () => {
    const [first, second] = await Promise.all([signUp(), signUp()]);

    expect([first.status, second.status]).toEqual([202, 202]);
    expect(first.text).toBe(second.text);

    const rows = await usersWithEmail("ada@example.com");
    expect(rows).toHaveLength(1);
    expect(mail.jobsNamed("send-welcome")).toHaveLength(1);
    expect(mail.jobsNamed("send-account-exists")).toHaveLength(1);
  });

  it("treats a double-clicked sign-up as one account (§9 row 9)", async () => {
    await signUp();
    await signUp();

    expect(await usersWithEmail("ada@example.com")).toHaveLength(1);
    expect(mail.jobsNamed("send-welcome")).toHaveLength(1);
  });

  describe("when the jobs Redis is down (§9 row 23)", () => {
    beforeEach(() => {
      mail.failWith = new QueueUnavailableError("mail");
    });

    it("still answers 202 for a new email, and the account exists", async () => {
      const res = await signUp();

      expect(res.status).toBe(202);
      expect(res.body).toEqual(ACCEPTED);
      expect(await usersWithEmail("ada@example.com")).toHaveLength(1);
    });

    it("still answers 202 for an existing email", async () => {
      await insertUser(db, { email: "ada@example.com" });

      const res = await signUp();

      expect(res.status).toBe(202);
      expect(res.body).toEqual(ACCEPTED);
    });
  });

  describe("invalid input (§9 row 1)", () => {
    it.each([
      ["a bad email", { email: "not-an-email" }],
      ["a short password", { password: "too-short" }],
      ["an unknown timezone", { timezone: "Mars/Base" }],
      ["an empty first name", { firstName: "  " }],
      ["a missing first name", { firstName: undefined }],
      ["an extra field", { role: "admin" }],
    ])("answers 422 VALIDATION_FAILED for %s, and creates nothing", async (_case, overrides) => {
      const res = await signUp(signUpBody(overrides));

      expect(res.status).toBe(422);
      expect(res.headers["content-type"]).toContain("application/problem+json");
      expect(res.body).toMatchObject({ errorCode: "VALIDATION_FAILED", statusCode: 422 });
      expect(res.body.errors).toEqual(expect.arrayContaining([expect.anything()]));
      expect(await db.select().from(users)).toHaveLength(0);
      expect(mail.jobs.size).toBe(0);
    });

    it("never echoes the password in the problem body", async () => {
      const res = await signUp(signUpBody({ password: "secret-9" }));

      expect(res.status).toBe(422);
      expect(res.text).not.toContain("secret-9");
    });
  });
});

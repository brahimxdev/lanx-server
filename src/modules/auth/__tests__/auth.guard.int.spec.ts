import type { IncomingMessage } from "node:http";
import { AuthenticationContext, JwtSigner, Public } from "@nestjs/authentication";
import { Controller, Get, type INestApplication, Module, Req } from "@nestjs/common";
import { getDrizzleToken } from "@nestjs/drizzle";
import { NodeAdapter } from "@nestjs/platform-node";
import { Test } from "@nestjs/testing";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/core/database/database.types.js";
import { ErrorsModule } from "@/core/errors/index.js";
import {
  type AuthenticatedUser,
  CurrentOwner,
  ThrottlingModule,
  TRUSTED_PROXIES,
} from "@/core/http/index.js";
import type { FilesService } from "@/modules/files/files.service.js";
import { UsersModule } from "@/modules/users/users.module.js";
import { UsersRepository } from "@/modules/users/users.repository.js";
import { UsersService } from "@/modules/users/users.service.js";
import { users } from "@/modules/users/users.tables.js";
import { TEST_AUTH_CONFIG, testAuthConfigModule } from "../../../../test/fakes/auth-config.js";
import { insertUser, insertVerifiedUser } from "../../../../test/factories/users.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  testDatabaseModule,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import {
  connectTestRedis,
  flushTestRedis,
  testRedisConfigModule,
} from "../../../../test/setup/redis.js";
import { AuthModule } from "../auth.module.js";

/** The `user` throttle set's default limit per minute (TRD §10). */
const USER_LIMIT_PER_MINUTE = 300;

interface ProbeRequest extends IncomingMessage {
  user?: AuthenticatedUser | null;
}

@Controller("probe")
class AuthProbeController {
  constructor(private readonly auth: AuthenticationContext<AuthenticatedUser>) {}

  /** What each of the three ways of reading the caller sees. */
  @Get("me")
  me(@CurrentOwner() ownerId: string, @Req() req: ProbeRequest) {
    return { ownerId, requestUser: req.user, contextUser: this.auth.user };
  }

  @Public()
  @Get("open")
  open(@Req() req: ProbeRequest) {
    return { ok: true, hasUser: Boolean(req.user) };
  }
}

/** `UsersModule` without Files: `validate()` only reads users by id. */
@Module({
  providers: [
    {
      provide: UsersService,
      inject: [getDrizzleToken()],
      useFactory: (db: Database) => new UsersService(new UsersRepository(db), {} as FilesService),
    },
  ],
  exports: [UsersService],
})
class TestUsersModule {}

/**
 * A fresh client address per request, from the IPv6 documentation range (counted per /64), so
 * the per-IP `default` set never fires and only the `user` set can.
 */
const randomClientIp = (): string => {
  const hextet = () => Math.floor(Math.random() * 0x10000).toString(16);
  return `2001:db8:${hextet()}:${hextet()}::1`;
};

/**
 * The real `AuthModule` (global guard, `LanxJwtProvider`, Drizzle store) in front of a probe
 * controller, with `ThrottlingModule` imported after it as in `AppModule`. Covers TRD §9 rows
 * 18–21 and 28, and §14 Q2.
 */
describe("Authentication guard", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let usersService: UsersService;

  beforeAll(async () => {
    db = connectTestDatabase();
    redis = connectTestRedis();
    const moduleRef = await Test.createTestingModule({
      imports: [
        testDatabaseModule(db),
        testAuthConfigModule(),
        testRedisConfigModule(),
        ErrorsModule,
        AuthModule,
        ThrottlingModule,
      ],
      controllers: [AuthProbeController],
    })
      .overrideModule(UsersModule)
      .useModule(TestUsersModule)
      .compile();
    app = moduleRef.createNestApplication(new NodeAdapter({ trustProxy: TRUSTED_PROXIES }));
    await app.init();
    usersService = app.get(UsersService);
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

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const http = () => request(app.getHttpServer());

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  describe("without a token", () => {
    it("answers 401 UNAUTHORIZED with a Bearer challenge", async () => {
      const res = await http().get("/probe/me");
      expectProblem(res, "UNAUTHORIZED", 401);
      expect(res.headers["www-authenticate"]).toMatch(/^Bearer realm=/);
    });

    it("lets a @Public() route through, with no user", async () => {
      const res = await http().get("/probe/open");
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true, hasUser: false });
    });

    it("ignores X-Dev-Owner-Id", async () => {
      const owner = await insertUser(db);
      const res = await http().get("/probe/me").set("X-Dev-Owner-Id", owner.id);
      expectProblem(res, "UNAUTHORIZED", 401);
    });
  });

  describe("with a valid token", () => {
    it("sets request.user and AuthenticationContext, and @CurrentOwner() reads it (§14 Q2)", async () => {
      const owner = await insertVerifiedUser(db);
      const token = await issueAccessToken(app, owner.id);

      const res = await http().get("/probe/me").set(authHeader(token));

      expect(res.status).toBe(200);
      const user = { id: owner.id, emailVerified: true };
      expect(res.body).toEqual({ ownerId: owner.id, requestUser: user, contextUser: user });
    });

    it("maps an unverified email", async () => {
      const owner = await insertUser(db);
      const token = await issueAccessToken(app, owner.id);

      const res = await http().get("/probe/me").set(authHeader(token));

      expect(res.body.requestUser).toEqual({ id: owner.id, emailVerified: false });
    });
  });

  describe("with a refused token", () => {
    it("answers 401 EXPIRED_TOKEN once the token has expired (row 19)", async () => {
      const owner = await insertUser(db);
      const token = await issueAccessToken(app, owner.id);

      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + 16 * 60_000);
      const res = await http().get("/probe/me").set(authHeader(token));

      expectProblem(res, "EXPIRED_TOKEN", 401);
      expect(res.headers["www-authenticate"]).toContain('error="invalid_token"');
    });

    it("answers 401 INVALID_TOKEN for a token signed with another secret (row 20)", async () => {
      const owner = await insertUser(db);
      const forged = new JwtSigner({
        key: "another-secret-that-is-at-least-32-chars",
        alg: "HS256",
        issuer: TEST_AUTH_CONFIG.jwtIssuer,
        audience: TEST_AUTH_CONFIG.jwtAudience,
        ttl: "15m",
      }).sign({ sub: owner.id });

      const res = await http().get("/probe/me").set(authHeader(forged));

      expectProblem(res, "INVALID_TOKEN", 401);
    });

    it("answers 401 INVALID_TOKEN for a malformed token", async () => {
      const res = await http().get("/probe/me").set(authHeader("not.a.jwt"));
      expectProblem(res, "INVALID_TOKEN", 401);
    });

    it("answers 401 INVALID_TOKEN for a deleted user (row 18)", async () => {
      const owner = await insertUser(db);
      const token = await issueAccessToken(app, owner.id);
      await db.delete(users).where(eq(users.id, owner.id));

      const res = await http().get("/probe/me").set(authHeader(token));

      expectProblem(res, "INVALID_TOKEN", 401);
    });
  });

  it("answers 503 with Retry-After when Postgres is unavailable (row 21)", async () => {
    const owner = await insertUser(db);
    const token = await issueAccessToken(app, owner.id);
    vi.spyOn(usersService, "findById").mockRejectedValueOnce(
      Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5432"), { code: "ECONNREFUSED" }),
    );

    const res = await http().get("/probe/me").set(authHeader(token));

    expectProblem(res, "SERVICE_UNAVAILABLE", 503);
    expect(res.headers["retry-after"]).toBeDefined();
  });

  it("runs before the throttler: a user's 301st request in a minute is 429 (row 28)", async () => {
    const [owner, other] = await Promise.all([insertUser(db), insertUser(db)]);
    const [token, otherToken] = await Promise.all([
      issueAccessToken(app, owner.id),
      issueAccessToken(app, other.id),
    ]);
    const call = (bearer: string) =>
      http().get("/probe/me").set(authHeader(bearer)).set("X-Forwarded-For", randomClientIp());

    for (let sent = 0; sent < USER_LIMIT_PER_MINUTE; sent += 50) {
      const batch = await Promise.all(Array.from({ length: 50 }, () => call(token)));
      expect(batch.map((res) => res.status)).toEqual(Array(50).fill(200));
    }

    const refused = await call(token);
    expectProblem(refused, "TOO_MANY_REQUESTS", 429);
    expect(refused.headers["retry-after"]).toBeDefined();

    expect((await call(otherToken)).status).toBe(200);
  }, 30_000);
});

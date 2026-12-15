import {
  Body,
  Controller,
  Get,
  HttpCode,
  type INestApplication,
  Logger,
  Param,
  Post,
} from "@nestjs/common";
import { Public } from "@nestjs/authentication";
import { NodeAdapter } from "@nestjs/platform-node";
import { Test } from "@nestjs/testing";
import { minutes, Throttle } from "@nestjs/throttler";
import { RedisContainer, type StartedRedisContainer } from "@testcontainers/redis";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { getContainerRuntimeClient } from "testcontainers";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppException, ErrorsModule, PlatformErrors } from "@/core/errors/index.js";
import {
  connectTestRedis,
  flushTestRedis,
  TEST_THROTTLE_CONFIG,
  testRedisConfigModule,
} from "../../../test/setup/redis.js";
import { REDIS_IMAGE } from "../../../test/setup/redis.global.js";
import { TRUSTED_PROXIES } from "./configure-http.js";
import { RedisThrottlerStorage } from "./redis-throttler-storage.js";
import { ThrottlingModule } from "./throttler.module.js";
import { AccountThrottle, PublicTokenThrottle } from "./throttling.js";

const STORAGE_OPTIONS = {
  keyPrefix: TEST_THROTTLE_CONFIG.keyPrefix,
  warnIntervalMs: TEST_THROTTLE_CONFIG.warnIntervalMs,
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

@Controller("probe")
class ThrottleProbeController {
  @Get("open")
  open() {
    return { ok: true };
  }

  @Get("tight")
  @Throttle({ default: { limit: 3, ttl: minutes(1) } })
  tight() {
    return { ok: true };
  }

  @Post("sign-in")
  @HttpCode(200)
  @AccountThrottle({ limit: 2, ttl: minutes(15) })
  signIn(@Body() body: unknown) {
    return { received: typeof body };
  }

  @Post("clients")
  @HttpCode(200)
  createClient(@Body() body: unknown) {
    return { received: typeof body };
  }

  @Post("public/:token/accept")
  @HttpCode(200)
  @Public()
  @PublicTokenThrottle()
  accept(@Param("token") token: string) {
    return { length: token.length };
  }

  @Get("public/:token")
  @Public()
  inactive() {
    throw new AppException(PlatformErrors.PUBLIC_LINK_INACTIVE);
  }
}

const createApp = async (redisUrl?: string): Promise<INestApplication<App>> => {
  const moduleRef = await Test.createTestingModule({
    imports: [testRedisConfigModule(redisUrl), ErrorsModule, ThrottlingModule],
    controllers: [ThrottleProbeController],
  }).compile();
  // As main.ts: the loopback test client is a trusted proxy, so X-Forwarded-For is the client.
  const app = moduleRef.createNestApplication(new NodeAdapter({ trustProxy: TRUSTED_PROXIES }));
  await app.init();
  return app;
};

describe("RedisThrottlerStorage (Redis)", () => {
  let redis: Redis;
  let storage: RedisThrottlerStorage;

  beforeAll(() => {
    redis = connectTestRedis();
    storage = new RedisThrottlerStorage(connectTestRedis(), STORAGE_OPTIONS);
  });

  afterAll(async () => {
    await storage.onApplicationShutdown();
    await redis.quit();
  });

  beforeEach(async () => {
    await flushTestRedis(redis);
  });

  it("counts hits and sets the window TTL on the first hit", async () => {
    const records = [];
    for (let i = 0; i < 3; i++) {
      records.push(await storage.increment("k", minutes(1), 5, minutes(1), "default"));
    }

    expect(records.map((record) => record.totalHits)).toEqual([1, 2, 3]);
    expect(records.every((record) => !record.isBlocked && record.timeToExpire === 60)).toBe(true);

    const key = storage.keyFor("k", "default");
    const pttl = await redis.pttl(key);
    expect(pttl).toBeGreaterThan(58_000);
    expect(pttl).toBeLessThanOrEqual(60_000);
    expect(await redis.get(key)).toBe("3");
  });

  it("starts a new window once the TTL has passed", async () => {
    await storage.increment("k", 300, 5, 300, "default");
    await storage.increment("k", 300, 5, 300, "default");
    await wait(450);

    const record = await storage.increment("k", 300, 5, 300, "default");
    expect(record.totalHits).toBe(1);
  });

  it("blocks for blockDuration after the limit, then counts from one again", async () => {
    const hit = () => storage.increment("k", minutes(1), 2, 600, "default");

    expect((await hit()).isBlocked).toBe(false);
    expect((await hit()).isBlocked).toBe(false);

    const over = await hit();
    expect(over).toMatchObject({ totalHits: 3, isBlocked: true, timeToBlockExpire: 1 });
    expect(await redis.pttl(`${storage.keyFor("k", "default")}:blocked`)).toBeGreaterThan(0);

    // Still blocked, and blocked hits aren't counted.
    expect(await hit()).toMatchObject({ totalHits: 3, isBlocked: true });

    await wait(750);
    expect(await hit()).toMatchObject({ totalHits: 1, isBlocked: false, timeToBlockExpire: 0 });
  });

  it("keeps sets apart for the same key", async () => {
    await storage.increment("k", minutes(1), 5, minutes(1), "default");
    const user = await storage.increment("k", minutes(1), 5, minutes(1), "user");
    expect(user.totalHits).toBe(1);
  });

  it("shares counts between two storages on one Redis", async () => {
    const other = new RedisThrottlerStorage(connectTestRedis(), STORAGE_OPTIONS);
    try {
      await storage.increment("shared", minutes(1), 2, minutes(1), "default");
      await other.increment("shared", minutes(1), 2, minutes(1), "default");
      const third = await storage.increment("shared", minutes(1), 2, minutes(1), "default");
      expect(third).toMatchObject({ totalHits: 3, isBlocked: true });
    } finally {
      await other.onApplicationShutdown();
    }
  });
});

describe("ThrottlingModule (HTTP)", () => {
  let redis: Redis;
  let app: INestApplication<App>;

  beforeAll(async () => {
    redis = connectTestRedis();
    app = await createApp();
  });

  afterAll(async () => {
    await app.close();
    await redis.quit();
  });

  beforeEach(async () => {
    await flushTestRedis(redis);
  });

  it("answers the 101st request from one IP in a minute with problem+json 429 and Retry-After", async () => {
    const server = app.getHttpServer();
    const ip = "203.0.113.10";

    for (let i = 0; i < 100; i++) {
      const res = await request(server).get("/probe/open").set("X-Forwarded-For", ip);
      expect(res.status).toBe(200);
    }

    const res = await request(server).get("/probe/open").set("X-Forwarded-For", ip);
    expect(res.status).toBe(429);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.headers["retry-after"]).toBe("60");
    expect(res.headers["retry-after-default"]).toBeUndefined();
    expect(res.headers["x-ratelimit-limit"]).toBeUndefined();
    expect(res.body).toMatchObject({
      success: false,
      errorCode: "TOO_MANY_REQUESTS",
      statusCode: 429,
      detail: "Slow down and retry later.",
      instance: "/probe/open",
    });

    const other = await request(server).get("/probe/open").set("X-Forwarded-For", "203.0.113.11");
    expect(other.status).toBe(200);
  });

  it("tracks IPv4-mapped and plain IPv4 addresses as one client", async () => {
    const server = app.getHttpServer();
    for (const ip of ["198.51.100.5", "::ffff:198.51.100.5", "198.51.100.5"]) {
      expect((await request(server).get("/probe/tight").set("X-Forwarded-For", ip)).status).toBe(
        200,
      );
    }
    const res = await request(server)
      .get("/probe/tight")
      .set("X-Forwarded-For", "::ffff:198.51.100.5");
    expect(res.status).toBe(429);
  });

  describe("account set", () => {
    const signIn = (email: string | undefined, ip = "203.0.113.20") =>
      request(app.getHttpServer())
        .post("/probe/sign-in")
        .set("X-Forwarded-For", ip)
        .send(email === undefined ? { password: "x" } : { email, password: "x" });

    it("limits per email and IP, and keeps emails apart", async () => {
      expect((await signIn("ada@example.com")).status).toBe(200);
      expect((await signIn("ada@example.com")).status).toBe(200);
      const blocked = await signIn("ada@example.com");
      expect(blocked.status).toBe(429);
      expect(blocked.headers["retry-after"]).toBe("900");

      expect((await signIn("grace@example.com")).status).toBe(200);
      expect((await signIn("ada@example.com", "203.0.113.21")).status).toBe(200);
    });

    it("normalises the email, so case and spacing don't open a new bucket", async () => {
      expect((await signIn("ada@example.com")).status).toBe(200);
      expect((await signIn("  ADA@Example.com ")).status).toBe(200);
      expect((await signIn("Ada@example.COM")).status).toBe(429);
    });

    it("leaves routes without @AccountThrottle() alone, whatever the body email", async () => {
      for (let i = 0; i < 4; i++) {
        const res = await request(app.getHttpServer())
          .post("/probe/clients")
          .set("X-Forwarded-For", "203.0.113.20")
          .send({ email: "ada@example.com" });
        expect(res.status).toBe(200);
      }
    });

    it("is skipped when the body has no email", async () => {
      for (let i = 0; i < 4; i++) expect((await signIn(undefined)).status).toBe(200);
    });

    it("never stores the email in Redis", async () => {
      await signIn("ada@example.com");
      const keys = await redis.keys("*");
      expect(keys.length).toBeGreaterThan(0);
      expect(keys.every((key) => /^lanx:throttle:(default|account):[0-9a-f]{64}$/.test(key))).toBe(
        true,
      );
    });
  });

  describe("publicToken set", () => {
    const TOKEN = "Tk".repeat(21) + "x";
    const OTHER = "Ot".repeat(21) + "x";
    let ip = 0;
    const accept = (token: string) =>
      request(app.getHttpServer())
        .post(`/probe/public/${token}/accept`)
        .set("X-Forwarded-For", `198.51.100.${++ip % 250}`);

    it("answers the 11th request in a minute on one token with 429 and Retry-After", async () => {
      for (let i = 0; i < 10; i++) expect((await accept(TOKEN)).status).toBe(200);

      const blocked = await accept(TOKEN);
      expect(blocked.status).toBe(429);
      expect(blocked.headers["content-type"]).toContain("application/problem+json");
      expect(blocked.headers["retry-after"]).toBe("60");
      expect(blocked.body).toMatchObject({ errorCode: "TOO_MANY_REQUESTS", statusCode: 429 });

      expect((await accept(OTHER)).status).toBe(200);
    });

    it("never stores the token in Redis", async () => {
      await accept(TOKEN);
      const keys = await redis.keys("*");
      expect(keys.some((key) => key.startsWith("lanx:throttle:publicToken:"))).toBe(true);
      expect(keys.every((key) => !key.includes(TOKEN))).toBe(true);
      expect(
        keys.every((key) => /^lanx:throttle:(default|publicToken):[0-9a-f]{64}$/.test(key)),
      ).toBe(true);
    });
  });

  it("renders PUBLIC_LINK_INACTIVE as problem+json 410", async () => {
    const res = await request(app.getHttpServer()).get("/probe/public/some-token");
    expect(res.status).toBe(410);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({
      success: false,
      errorCode: "PUBLIC_LINK_INACTIVE",
      title: "Link no longer active",
      statusCode: 410,
    });
  });

  it("holds limits across two app instances sharing Redis", async () => {
    const second = await createApp();
    try {
      const ip = "203.0.113.30";
      const statuses: number[] = [];
      for (let i = 0; i < 4; i++) {
        const server = i % 2 === 0 ? app.getHttpServer() : second.getHttpServer();
        const res = await request(server).get("/probe/tight").set("X-Forwarded-For", ip);
        statuses.push(res.status);
      }
      expect(statuses).toEqual([200, 200, 200, 429]);
    } finally {
      await second.close();
    }
  });
});

describe("ThrottlingModule with Redis paused (fail open)", () => {
  let container: StartedRedisContainer;
  let app: INestApplication<App>;

  const pause = async (paused: boolean) => {
    const runtime = await getContainerRuntimeClient();
    const handle = runtime.container.getById(container.getId());
    await (paused ? handle.pause() : handle.unpause());
  };

  beforeAll(async () => {
    container = await new RedisContainer(REDIS_IMAGE).start();
    app = await createApp(container.getConnectionUrl());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await app?.close();
    await container?.stop();
  });

  it("lets requests through and logs one warning per interval", async () => {
    const server = app.getHttpServer();
    const ip = "203.0.113.40";
    // Counted while Redis is up: the 4th request would be refused.
    for (let i = 0; i < 3; i++) {
      expect((await request(server).get("/probe/tight").set("X-Forwarded-For", ip)).status).toBe(
        200,
      );
    }

    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    await pause(true);
    try {
      for (let i = 0; i < 5; i++) {
        const res = await request(server).get("/probe/tight").set("X-Forwarded-For", ip);
        expect(res.status).toBe(200);
      }
    } finally {
      await pause(false);
    }

    const failOpen = warn.mock.calls.filter(([message]) =>
      String(message).includes("failing open"),
    );
    expect(failOpen).toHaveLength(1);

    // Back up: the three hits counted before the pause still apply.
    const after = await request(server).get("/probe/tight").set("X-Forwarded-For", ip);
    expect(after.status).toBe(429);
  });
});

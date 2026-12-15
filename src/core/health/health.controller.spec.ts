import type { INestApplication } from "@nestjs/common";
import { APP_FILTER } from "@nestjs/core";
import { getDrizzleToken } from "@nestjs/drizzle";
import { NodeAdapter } from "@nestjs/platform-node";
import { Test } from "@nestjs/testing";
import { TerminusModule } from "@nestjs/terminus";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppExceptionFilter } from "@/core/errors/app-exception-filter.js";
import { HealthController } from "./health.controller.js";
import { CACHE_REDIS_PROBE, HealthIndicators, JOBS_REDIS_PROBE } from "./health.indicators.js";

describe("HealthController", () => {
  let app: INestApplication<App>;
  const db = { execute: vi.fn() };
  const cacheRedis = { ping: vi.fn() };
  const jobsRedis = { ping: vi.fn() };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [TerminusModule.forRoot({ logger: false })],
      controllers: [HealthController],
      providers: [
        HealthIndicators,
        { provide: getDrizzleToken(), useValue: db },
        { provide: CACHE_REDIS_PROBE, useValue: cacheRedis },
        { provide: JOBS_REDIS_PROBE, useValue: jobsRedis },
        // As in the app: the global problem+json filter must not reshape a failed check.
        { provide: APP_FILTER, useClass: AppExceptionFilter },
      ],
    }).compile();
    app = moduleRef.createNestApplication(new NodeAdapter(), { logger: false });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    db.execute.mockReset().mockResolvedValue({ rows: [{ "?column?": 1 }] });
    cacheRedis.ping.mockReset().mockResolvedValue(undefined);
    jobsRedis.ping.mockReset().mockResolvedValue(undefined);
  });

  it("answers liveness without touching any dependency", async () => {
    db.execute.mockRejectedValue(new Error("connection refused"));

    const res = await request(app.getHttpServer()).get("/health/live");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
    expect(res.headers["cache-control"]).toContain("no-store");
    expect(db.execute).not.toHaveBeenCalled();
  });

  it("is ready when Postgres and both Redis answer", async () => {
    const res = await request(app.getHttpServer()).get("/health/ready");

    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toContain("no-store");
    expect(res.body).toMatchObject({
      status: "ok",
      info: {
        database: { status: "up" },
        cache: { status: "up" },
        jobs: { status: "up" },
      },
      error: {},
    });
  });

  it("answers 503 with Terminus' JSON body, not problem+json, when Postgres is down", async () => {
    db.execute.mockRejectedValue(new Error("connection refused"));

    const res = await request(app.getHttpServer()).get("/health/ready");

    expect(res.status).toBe(503);
    expect(res.headers["content-type"]).toContain("application/json");
    expect(res.headers["content-type"]).not.toContain("problem+json");
    expect(res.body).toMatchObject({
      status: "error",
      error: { database: { status: "down" } },
      info: { cache: { status: "up" }, jobs: { status: "up" } },
    });
    expect(res.body).not.toHaveProperty("errorCode");
  });

  it("stays ready but degraded when a Redis is unreachable", async () => {
    cacheRedis.ping.mockRejectedValue(new Error("Stream isn't writeable"));
    jobsRedis.ping.mockRejectedValue(new Error("Stream isn't writeable"));

    const res = await request(app.getHttpServer()).get("/health/ready");

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: "degraded",
      info: {
        database: { status: "up" },
        cache: { status: "degraded" },
        jobs: { status: "degraded" },
      },
    });
  });

  it("treats a ping that hangs past the timeout as a failure", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      db.execute.mockReturnValue(new Promise(() => undefined));
      const pending = request(app.getHttpServer())
        .get("/health/ready")
        .then((res) => res);
      await vi.advanceTimersByTimeAsync(1_500);
      const res = await pending;

      expect(res.status).toBe(503);
      expect(res.body.error).toMatchObject({ database: { status: "down" } });
    } finally {
      vi.useRealTimers();
    }
  });
});

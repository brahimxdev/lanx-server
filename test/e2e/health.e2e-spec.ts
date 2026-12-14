import type { INestApplication } from "@nestjs/common";
import { NodeAdapter } from "@nestjs/platform-node";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../../src/app.module.js";
import { appConfig, type AppConfig } from "../../src/config/index.js";
import { HEALTH_ROUTES } from "../../src/core/health/index.js";
import { configureHttp, TRUSTED_PROXIES } from "../../src/core/http/index.js";

/** Against the local services (docker compose), like the other e2e specs. */
describe("Health checks (e2e)", () => {
  let app: INestApplication<App>;
  let apiPrefix: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication(new NodeAdapter({ trustProxy: TRUSTED_PROXIES }));
    const config = app.get<AppConfig>(appConfig.KEY);
    // As main.ts.
    apiPrefix = `/api/${config.apiVersion}`;
    app.setGlobalPrefix(apiPrefix.slice(1), { exclude: HEALTH_ROUTES });
    configureHttp(app, config);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("serves liveness outside the versioned prefix, with no token", async () => {
    const res = await request(app.getHttpServer()).get("/health/live");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
  });

  it("is ready against the running Postgres and Redis", async () => {
    const res = await request(app.getHttpServer()).get("/health/ready");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: "ok",
      info: {
        database: { status: "up" },
        cache: { status: "up" },
        jobs: { status: "up" },
      },
    });
  });

  it("is not served under the api prefix", async () => {
    const res = await request(app.getHttpServer()).get(`${apiPrefix}/health/live`);
    expect(res.status).toBe(404);
  });

  it("is never rate limited", async () => {
    // One past the `default` set's 100 per minute.
    const agent = request.agent(app.getHttpServer());
    for (let i = 0; i < 101; i++) {
      const res = await agent.get("/health/live");
      expect(res.status).toBe(200);
    }
  });
});

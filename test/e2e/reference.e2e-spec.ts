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
describe("Reference lists (e2e)", () => {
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

  it("serves countries with no token, cacheable for a day", async () => {
    const res = await request(app.getHttpServer()).get(`${apiPrefix}/reference/countries`);

    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("public, max-age=86400");
    expect(res.body.data).toHaveLength(249);
    expect(res.body.data).toContainEqual({
      code: "GB",
      name: "United Kingdom",
      defaultCurrency: "GBP",
    });
  });

  it("serves currencies with no token, cacheable for a day", async () => {
    const res = await request(app.getHttpServer()).get(`${apiPrefix}/reference/currencies`);

    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("public, max-age=86400");
    expect(res.body.data).toContainEqual({
      code: "JPY",
      name: "Japanese Yen",
      symbol: "¥",
      narrowSymbol: "¥",
      minorUnits: 0,
    });
  });

  it("serves professions with no token, cacheable for a day", async () => {
    const res = await request(app.getHttpServer()).get(`${apiPrefix}/reference/professions`);

    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("public, max-age=86400");
    expect(res.body.data).toContainEqual({
      code: "web_developer",
      label: "Web developer",
      category: "development",
    });
  });
});

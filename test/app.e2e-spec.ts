import { Test } from "@nestjs/testing";
import { Public } from "@nestjs/authentication";
import { Body, Controller, Get, type INestApplication, Param, Post } from "@nestjs/common";
import { TracerService } from "@nestjs/observe";
import { NodeAdapter } from "@nestjs/platform-node";
import { minutes, Throttle } from "@nestjs/throttler";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { AppModule } from "../src/app.module.js";
import { appConfig, type AppConfig } from "../src/config/index.js";
import { AppException, PlatformErrors } from "../src/core/errors/index.js";
import { configureHttp, TRUSTED_PROXIES } from "../src/core/http/index.js";
import { ObserveInstrument } from "../src/core/observability/observe.js";

const createWidgetSchema = z.strictObject({
  name: z.string().trim().min(1),
  size: z.number().int().min(1).max(20),
  color: z.string().trim().min(1),
});
const widgetParamsSchema = z.object({ widgetId: z.uuid() });

@Public()
@Controller("widgets")
class WidgetsProbeController {
  @Post()
  create(@Body({ schema: createWidgetSchema }) body: z.infer<typeof createWidgetSchema>) {
    return body;
  }

  @Get(":widgetId")
  findOne(@Param({ schema: widgetParamsSchema }) { widgetId }: z.infer<typeof widgetParamsSchema>) {
    throw new AppException(PlatformErrors.NOT_FOUND, { detail: `Widget ${widgetId} not found.` });
  }
}

@Public()
@Controller("throttle-probe")
class ThrottleProbeController {
  @Get()
  @Throttle({ default: { limit: 2, ttl: minutes(1) } })
  probe() {
    return { ok: true };
  }
}

@Controller("protected-probe")
class ProtectedProbeController {
  @Get()
  probe() {
    return { ok: true };
  }
}

@Public()
@Controller("trace-probe")
class TraceProbeController {
  constructor(private readonly tracer: TracerService) {}

  @Get()
  probe() {
    return { traceId: this.tracer.currentTraceId() };
  }
}

// Fresh per run: counters live in the shared dev Redis, and a rerun within a minute must not start blocked.
const randomClientIp = (): string => {
  const hextet = () => Math.floor(Math.random() * 0x10000).toString(16);
  return `2001:db8:${hextet()}:${hextet()}::1`;
};

describe("Platform HTTP behaviour (e2e)", () => {
  let app: INestApplication<App>;
  let frontEndOrigin: string;

  beforeAll(async () => {
    // As main.ts: instrumented, so requests run in a NestJS Observe trace (reporting is off).
    const moduleRef = await Test.createTestingModule(
      {
        imports: [AppModule],
        controllers: [
          WidgetsProbeController,
          ThrottleProbeController,
          ProtectedProbeController,
          TraceProbeController,
        ],
      },
      ObserveInstrument ? { instrument: ObserveInstrument } : {},
    ).compile();
    // As main.ts: the loopback test client is a trusted proxy, so X-Forwarded-For is the client.
    app = moduleRef.createNestApplication(new NodeAdapter({ trustProxy: TRUSTED_PROXIES }), {
      rawBody: true,
    });
    const config = app.get<AppConfig>(appConfig.KEY);
    frontEndOrigin = new URL(config.frontEndDomain).origin;
    configureHttp(app, config);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.headers["x-request-id"]).toBeTruthy();
    expect(res.body).toMatchObject({
      success: false,
      errorCode,
      statusCode,
      requestId: res.headers["x-request-id"],
    });
  };

  it("returns VALIDATION_FAILED with field errors for an invalid body", async () => {
    const res = await request(app.getHttpServer())
      .post("/widgets")
      .send({ name: "Bolt", size: 99 });
    expectProblem(res, "VALIDATION_FAILED", 422);
    expect(res.body.instance).toBe("/widgets");
    expect(res.body.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "size" }),
        expect.objectContaining({ path: "color" }),
      ]),
    );
  });

  it("returns MALFORMED_REQUEST for invalid JSON", async () => {
    const res = await request(app.getHttpServer())
      .post("/widgets")
      .set("Content-Type", "application/json")
      .send("{ not json");
    expectProblem(res, "MALFORMED_REQUEST", 400);
  });

  it("returns NOT_FOUND with the service's detail for a missing widget", async () => {
    const id = crypto.randomUUID();
    const res = await request(app.getHttpServer()).get(`/widgets/${id}?x=1`);
    expectProblem(res, "NOT_FOUND", 404);
    expect(res.body.detail).toBe(`Widget ${id} not found.`);
    expect(res.body.instance).toBe(`/widgets/${id}`);
  });

  it("returns NOT_FOUND for an unknown route", async () => {
    const res = await request(app.getHttpServer()).get("/nope");
    expectProblem(res, "NOT_FOUND", 404);
  });

  it("uses the request id as the NestJS Observe trace id", async () => {
    const minted = await request(app.getHttpServer()).get("/trace-probe");
    expect(minted.status).toBe(200);
    expect(minted.body.traceId).toBeTruthy();
    expect(minted.body.traceId).toBe(minted.headers["x-request-id"]);

    const adopted = await request(app.getHttpServer())
      .get("/trace-probe")
      .set("X-Request-Id", "lb-req-42");
    expect(adopted.body.traceId).toBe("lb-req-42");
    expect(adopted.headers["x-request-id"]).toBe("lb-req-42");
  });

  it("echoes a well-formed incoming request id and replaces a malformed one", async () => {
    const echoed = await request(app.getHttpServer()).get("/nope").set("X-Request-Id", "abc-123");
    expect(echoed.headers["x-request-id"]).toBe("abc-123");
    expect(echoed.body.requestId).toBe("abc-123");

    const replaced = await request(app.getHttpServer()).get("/nope").set("X-Request-Id", "bad id!");
    expect(replaced.headers["x-request-id"]).not.toBe("bad id!");
  });

  it("still serves successful requests", async () => {
    const res = await request(app.getHttpServer())
      .post("/widgets")
      .send({ name: "Bolt", size: 3, color: "red" });
    expect(res.status).toBe(201);
    expect(res.headers["x-request-id"]).toBeTruthy();
  });

  it("answers 401 UNAUTHORIZED with a Bearer challenge on a protected route without a token", async () => {
    const res = await request(app.getHttpServer()).get("/protected-probe");
    expectProblem(res, "UNAUTHORIZED", 401);
    expect(res.headers["www-authenticate"]).toMatch(/^Bearer realm=/);
  });

  it("answers a client over its limit with problem+json 429 TOO_MANY_REQUESTS and Retry-After", async () => {
    const ip = randomClientIp();
    const probe = () =>
      request(app.getHttpServer()).get("/throttle-probe").set("X-Forwarded-For", ip);

    expect((await probe()).status).toBe(200);
    expect((await probe()).status).toBe(200);

    const res = await probe();
    expectProblem(res, "TOO_MANY_REQUESTS", 429);
    expect(res.headers["retry-after"]).toBe("60");
    expect(res.body.instance).toBe("/throttle-probe");
  });

  describe("CORS", () => {
    const preflight = (origin: string) =>
      request(app.getHttpServer())
        .options("/widgets")
        .set("Origin", origin)
        .set("Access-Control-Request-Method", "POST")
        .set("Access-Control-Request-Headers", "content-type,authorization");

    it("allows the web app's origin with credentials", async () => {
      const res = await preflight(frontEndOrigin);
      expect(res.status).toBe(204);
      expect(res.headers["access-control-allow-origin"]).toBe(frontEndOrigin);
      expect(res.headers["access-control-allow-credentials"]).toBe("true");
      expect(res.headers["access-control-allow-methods"]).toBe("GET,POST,PATCH,DELETE");
      expect(res.headers["access-control-allow-headers"]).toBe(
        "Authorization,Content-Type,Idempotency-Key,X-Request-Id,X-Requested-With",
      );
    });

    it("exposes the request id, Retry-After and Idempotent-Replayed to the web app", async () => {
      const res = await request(app.getHttpServer()).get("/nope").set("Origin", frontEndOrigin);
      expect(res.headers["access-control-expose-headers"]).toBe(
        "X-Request-Id,Retry-After,Idempotent-Replayed",
      );
    });

    it("sends no CORS headers to another origin", async () => {
      const res = await preflight("https://evil.example");
      const corsHeaders = Object.keys(res.headers).filter((name) =>
        name.startsWith("access-control-"),
      );
      expect(corsHeaders).toEqual([]);
    });
  });

  it("sends the helmet default security headers", async () => {
    const res = await request(app.getHttpServer()).get("/nope");
    expect(res.headers).toMatchObject({
      "content-security-policy": expect.stringContaining("default-src 'self'"),
      "cross-origin-opener-policy": "same-origin",
      "cross-origin-resource-policy": "same-origin",
      "strict-transport-security": expect.stringContaining("max-age="),
      "x-content-type-options": "nosniff",
      "x-frame-options": "SAMEORIGIN",
      "referrer-policy": "no-referrer",
    });
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });

  describe("CSRF protection", () => {
    const widget = { name: "Bolt", size: 3, color: "red" };

    it("refuses a cross-origin POST with 403 FORBIDDEN", async () => {
      const res = await request(app.getHttpServer())
        .post("/widgets")
        .set("Origin", "https://evil.example")
        .send(widget);
      expectProblem(res, "FORBIDDEN", 403);
    });

    it("refuses a POST the browser marks cross-site", async () => {
      const res = await request(app.getHttpServer())
        .post("/widgets")
        .set("Sec-Fetch-Site", "cross-site")
        .send(widget);
      expectProblem(res, "FORBIDDEN", 403);
    });

    it("lets the web app's origin POST", async () => {
      const res = await request(app.getHttpServer())
        .post("/widgets")
        .set("Origin", frontEndOrigin)
        .set("Sec-Fetch-Site", "same-site")
        .send(widget);
      expect(res.status).toBe(201);
    });
  });
});

const createPrefixedApp = async (
  configOverride?: (config: AppConfig) => AppConfig,
): Promise<INestApplication<App>> => {
  let builder = Test.createTestingModule({ imports: [AppModule] });
  if (configOverride) {
    // A factory, so the real config is read after .env is loaded.
    builder = builder
      .overrideProvider(appConfig.KEY)
      .useFactory({ factory: () => configOverride(appConfig()) });
  }
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication<INestApplication<App>>(
    new NodeAdapter({ trustProxy: TRUSTED_PROXIES }),
    { rawBody: true },
  );
  const config = app.get<AppConfig>(appConfig.KEY);
  app.setGlobalPrefix(`api/${config.apiVersion}`);
  configureHttp(app, config);
  await app.init();
  return app;
};

describe("OpenAPI document (e2e)", () => {
  describe("outside production", () => {
    let app: INestApplication<App>;

    beforeAll(async () => {
      app = await createPrefixedApp();
    });

    afterAll(async () => {
      await app.close();
    });

    it("serves an OpenAPI 3 document with the Files request bodies from Zod", async () => {
      const res = await request(app.getHttpServer()).get("/docs-json");

      expect(res.status).toBe(200);
      expect(res.body.openapi).toMatch(/^3\./);
      expect(res.body.info).toMatchObject({ title: "Lanx API", version: "v1" });

      const createUpload = res.body.paths["/api/v1/files/uploads"].post;
      const body = createUpload.requestBody.content["application/json"].schema;
      expect(body.properties.purpose.enum).toEqual(expect.arrayContaining(["avatar", "receipt"]));
      expect(body.required).toEqual(
        expect.arrayContaining(["purpose", "fileName", "contentType", "sizeBytes"]),
      );
      expect(
        createUpload.responses["201"].content["application/json"].schema.properties,
      ).toHaveProperty("upload");
    });

    it("lists every Files route as bearer-secured", async () => {
      const res = await request(app.getHttpServer()).get("/docs-json");

      expect(res.body.components.securitySchemes["access-token"]).toMatchObject({
        type: "http",
        scheme: "bearer",
      });
      const filesPaths = Object.entries(
        res.body.paths as Record<string, Record<string, unknown>>,
      ).filter(([path]) => path.startsWith("/api/v1/files"));
      expect(filesPaths.length).toBeGreaterThanOrEqual(4);
      for (const [, operations] of filesPaths) {
        for (const operation of Object.values(operations) as { security?: unknown }[]) {
          expect(operation.security).toEqual([{ "access-token": [] }]);
        }
      }
    });

    it("serves the UI at /docs, outside the /api/v1 prefix", async () => {
      const ui = await request(app.getHttpServer()).get("/docs").redirects(1);
      expect(ui.status).toBe(200);
      expect(ui.headers["content-type"]).toContain("text/html");

      const prefixed = await request(app.getHttpServer()).get("/api/v1/docs-json");
      expect(prefixed.status).toBe(404);
    });
  });

  describe("in production", () => {
    let app: INestApplication<App>;

    beforeAll(async () => {
      app = await createPrefixedApp((config) => ({
        ...config,
        environment: "production",
        isDev: false,
        isProd: true,
      }));
    });

    afterAll(async () => {
      await app.close();
    });

    it("does not mount /docs or /docs-json", async () => {
      const json = await request(app.getHttpServer()).get("/docs-json");
      const ui = await request(app.getHttpServer()).get("/docs");

      expect(json.status).toBe(404);
      expect(ui.status).toBe(404);
    });
  });
});

describe("Docs origin (e2e)", () => {
  const docsOrigin = "https://docs.example";
  let app: INestApplication<App>;

  const preflight = (origin: string) =>
    request(app.getHttpServer())
      .options("/api/v1/auth/sign-in")
      .set("Origin", origin)
      .set("Access-Control-Request-Method", "POST")
      .set("Access-Control-Request-Headers", "content-type,authorization");

  beforeAll(async () => {
    app = await createPrefixedApp((config) => ({ ...config, docsOrigin }));
  });

  afterAll(async () => {
    await app.close();
  });

  it("allows the docs origin without credentials", async () => {
    const res = await preflight(docsOrigin);
    expect(res.status).toBe(204);
    expect(res.headers["access-control-allow-origin"]).toBe(docsOrigin);
    expect(res.headers["access-control-allow-credentials"]).toBeUndefined();
    expect(res.headers["access-control-allow-headers"]).toBe(
      "Authorization,Content-Type,Idempotency-Key,X-Request-Id,X-Requested-With",
    );
  });

  it("still sends no CORS headers to another origin", async () => {
    const res = await preflight("https://evil.example");
    const corsHeaders = Object.keys(res.headers).filter((name) =>
      name.startsWith("access-control-"),
    );
    expect(corsHeaders).toEqual([]);
  });

  it("lets the docs origin POST cross-site", async () => {
    const res = await request(app.getHttpServer())
      .post("/api/v1/auth/sign-in")
      .set("Origin", docsOrigin)
      .set("Sec-Fetch-Site", "cross-site")
      .send({});
    expect(res.status).not.toBe(403);
  });

  it("still refuses another origin's cross-site POST", async () => {
    const res = await request(app.getHttpServer())
      .post("/api/v1/auth/sign-in")
      .set("Origin", "https://evil.example")
      .set("Sec-Fetch-Site", "cross-site")
      .send({});
    expect(res.status).toBe(403);
  });
});

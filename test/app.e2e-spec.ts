import { Test } from "@nestjs/testing";
import { Body, Controller, Get, type INestApplication, Param, Post } from "@nestjs/common";
import { NodeAdapter } from "@nestjs/platform-node";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { AppModule } from "../src/app.module.js";
import { AppException, PlatformErrors } from "../src/core/errors/index.js";
import { Public } from "../src/modules/auth/index.js";

const createWidgetSchema = z.strictObject({
  name: z.string().trim().min(1),
  size: z.number().int().min(1).max(20),
  color: z.string().trim().min(1),
});
const widgetParamsSchema = z.object({ widgetId: z.uuid() });

/** Test-only routes that exercise validation and AppException mapping. */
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

describe("Error responses (e2e)", () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
      controllers: [WidgetsProbeController],
    }).compile();
    app = moduleRef.createNestApplication(new NodeAdapter());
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
    const res = await request(app.getHttpServer()).post("/widgets").send({ name: "Bolt", size: 99 });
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
});

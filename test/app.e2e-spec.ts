import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import { NodeAdapter } from "@nestjs/platform-node";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module.js";

describe("Error responses (e2e)", () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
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
    const res = await request(app.getHttpServer()).post("/cats").send({ name: "Tom", age: 99 });
    expectProblem(res, "VALIDATION_FAILED", 422);
    expect(res.body.instance).toBe("/cats");
    expect(res.body.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "age" }),
        expect.objectContaining({ path: "breed" }),
      ]),
    );
  });

  it("returns MALFORMED_REQUEST for invalid JSON", async () => {
    const res = await request(app.getHttpServer())
      .post("/cats")
      .set("Content-Type", "application/json")
      .send("{ not json");
    expectProblem(res, "MALFORMED_REQUEST", 400);
  });

  it("returns NOT_FOUND with the service's detail for a missing cat", async () => {
    const id = crypto.randomUUID();
    const res = await request(app.getHttpServer()).get(`/cats/${id}?x=1`);
    expectProblem(res, "NOT_FOUND", 404);
    expect(res.body.detail).toBe(`Cat ${id} not found.`);
    expect(res.body.instance).toBe(`/cats/${id}`);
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
      .post("/cats")
      .send({ name: "Tom", age: 3, breed: "Tabby" });
    expect(res.status).toBe(201);
    expect(res.headers["x-request-id"]).toBeTruthy();
  });
});

import { HttpException } from "@nestjs/common";
import { IdempotencyStoreTimeoutError } from "@nestjs/idempotency";
import { describe, expect, it } from "vitest";
import { toProblem } from "../problem.js";
import { mapIdempotencyError } from "./idempotency.js";

/** The exception the package's HTTP context throws for a rejected key. */
const rejection = (code: string, status: number) =>
  new HttpException({ statusCode: status, error: "x", code, message: "package message" }, status);

describe("mapIdempotencyError", () => {
  it.each([
    ["IDEMPOTENCY_KEY_REQUIRED", 400],
    ["IDEMPOTENCY_KEY_INVALID", 400],
    ["IDEMPOTENCY_KEY_IN_USE", 409],
    ["IDEMPOTENCY_KEY_REUSED", 422],
  ])("maps %s to the platform code with status %i", (code, status) => {
    const { problem, headers } = toProblem(rejection(code, status));

    expect(problem).toMatchObject({ errorCode: code, statusCode: status });
    expect(problem.detail).not.toBe("package message");
    expect(headers).toBeUndefined();
  });

  it("maps a store timeout to 503 with Retry-After", () => {
    const { problem, headers } = toProblem(new IdempotencyStoreTimeoutError("acquire", 10_000));

    expect(problem).toMatchObject({ errorCode: "SERVICE_UNAVAILABLE", statusCode: 503 });
    expect(headers).toEqual({ "Retry-After": "5" });
  });

  it("ignores other HttpExceptions, including ones with an unrelated code", () => {
    expect(mapIdempotencyError(new HttpException("nope", 409))).toBeUndefined();
    expect(mapIdempotencyError(rejection("SOMETHING_ELSE", 409))).toBeUndefined();
    expect(mapIdempotencyError(rejection("IDEMPOTENCY_RECORD_UNREADABLE", 500))).toBeUndefined();
    expect(mapIdempotencyError(new Error("IDEMPOTENCY_KEY_REUSED"))).toBeUndefined();
  });
});

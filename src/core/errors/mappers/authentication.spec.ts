import { ForbiddenException, HttpException, UnauthorizedException } from "@nestjs/common";
import { AuthenticationError, RefreshTokenError } from "@nestjs/authentication";
import { describe, expect, it } from "vitest";
import { toProblem } from "../problem.js";
import { mapAuthenticationError } from "./authentication.js";

const BEARER = 'Bearer realm="api"';

/** What `JwtBearerProvider` throws for a token it refuses (RFC 6750 §3.1). */
const rejected = (description: string) =>
  new AuthenticationError(description, {
    challenge: `Bearer realm="api", error="invalid_token", error_description="${description}"`,
  });

/** What the guard throws for a provider's refusal: Nest's exception, the refusal as its cause. */
const viaGuard = (cause: AuthenticationError) =>
  new UnauthorizedException(cause.message, {
    cause,
    ...(cause.code && { errorCode: cause.code, description: cause.code }),
  });

describe("mapAuthenticationError", () => {
  it.each([
    [
      "no credentials (the guard)",
      new UnauthorizedException(undefined, { errorCode: "missing_credentials" }),
      "UNAUTHORIZED",
      401,
    ],
    ["an expired token", viaGuard(rejected("token expired")), "EXPIRED_TOKEN", 401],
    ["a bad signature", viaGuard(rejected("invalid signature")), "INVALID_TOKEN", 401],
    ["a deleted user", viaGuard(rejected("unknown subject")), "INVALID_TOKEN", 401],
    ["a malformed token", viaGuard(rejected("malformed token")), "INVALID_TOKEN", 401],
    ["a reused refresh token", new RefreshTokenError("reused"), "INVALID_TOKEN", 401],
    [
      "an unverified email (the guard)",
      new ForbiddenException("Email address not verified", {
        errorCode: "email_unverified",
        description: "email_unverified",
      }),
      "EMAIL_NOT_VERIFIED",
      403,
    ],
    [
      "a second factor outstanding",
      new UnauthorizedException("Second factor required", { errorCode: "mfa_required" }),
      "UNAUTHORIZED",
      401,
    ],
    [
      "too many attempts",
      new AuthenticationError("Too many attempts", { code: "too_many_attempts" }),
      "TOO_MANY_REQUESTS",
      429,
    ],
    ["a bare AuthenticationError", new AuthenticationError(), "UNAUTHORIZED", 401],
  ])("maps %s to %s", (_, error, errorCode, statusCode) => {
    const { problem } = toProblem(error);
    expect(problem).toMatchObject({ errorCode, statusCode });
  });

  it("never sends the package's own code", () => {
    const { problem } = toProblem(
      new UnauthorizedException(undefined, { errorCode: "missing_credentials" }),
    );
    expect(JSON.stringify(problem)).not.toContain("missing_credentials");
  });

  it("keeps WWW-Authenticate from a refusal's challenge", () => {
    const refusal = rejected("token expired");
    expect(toProblem(viaGuard(refusal)).headers).toEqual({ "WWW-Authenticate": refusal.challenge });
    expect(toProblem(new AuthenticationError("x", { challenge: BEARER })).headers).toEqual({
      "WWW-Authenticate": BEARER,
    });
  });

  it("drops a challenge on a non-401", () => {
    const cause = new AuthenticationError("Forbidden", { challenge: BEARER });
    const exception = new ForbiddenException("Forbidden", { cause });
    expect(mapAuthenticationError(exception)).toEqual({
      error: expect.objectContaining({ code: "FORBIDDEN" }),
    });
  });

  it("turns details.retryAfter into Retry-After", () => {
    const { headers } = toProblem(
      new AuthenticationError("Too many attempts", {
        code: "too_many_attempts",
        details: { retryAfter: 29.2 },
      }),
    );
    expect(headers).toEqual({ "Retry-After": "30" });
  });

  it("ignores errors that aren't the package's", () => {
    expect(mapAuthenticationError(Object.assign(new Error("x"), { status: 401 }))).toBeUndefined();
    expect(mapAuthenticationError(new HttpException("x", 401))).toBeUndefined();
    expect(mapAuthenticationError(new UnauthorizedException())).toBeUndefined();
    expect(mapAuthenticationError({ status: 401, code: "missing_credentials" })).toBeUndefined();
  });
});

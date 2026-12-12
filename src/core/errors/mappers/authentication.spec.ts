import { HttpException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { toProblem } from "../problem.js";
import { mapAuthenticationError } from "./authentication.js";

/** Fakes shaped like `@nestjs/authentication`'s errors (installed in 02-07). */
class AuthenticationError extends Error {
  constructor(
    readonly status: number,
    options: { code?: string; message?: string; challenge?: string; details?: Record<string, unknown> } = {},
  ) {
    super(options.message ?? "Unauthorized");
    if (options.code) Object.assign(this, { code: options.code });
    if (options.challenge) Object.assign(this, { challenge: options.challenge });
    if (options.details) Object.assign(this, { details: options.details });
  }
}
class JwtError extends AuthenticationError {}
class RefreshTokenError extends AuthenticationError {}

const BEARER = 'Bearer realm="lanx"';

describe("mapAuthenticationError", () => {
  it.each([
    ["missing_credentials", new AuthenticationError(401, { code: "missing_credentials" }), "UNAUTHORIZED", 401],
    [
      "an expired JwtError (message)",
      new JwtError(401, { message: "token expired" }),
      "EXPIRED_TOKEN",
      401,
    ],
    [
      "an expired JwtError (challenge)",
      new JwtError(401, {
        challenge: 'Bearer realm="lanx", error="invalid_token", error_description="token expired"',
      }),
      "EXPIRED_TOKEN",
      401,
    ],
    ["another JwtError", new JwtError(401, { message: "invalid signature" }), "INVALID_TOKEN", 401],
    ["invalid_token", new AuthenticationError(401, { code: "invalid_token" }), "INVALID_TOKEN", 401],
    ["a RefreshTokenError", new RefreshTokenError(401, { message: "reused" }), "INVALID_TOKEN", 401],
    ["email_unverified", new AuthenticationError(403, { code: "email_unverified" }), "EMAIL_NOT_VERIFIED", 403],
    ["too_many_attempts", new AuthenticationError(401, { code: "too_many_attempts" }), "TOO_MANY_REQUESTS", 429],
    ["a CSRF refusal", new AuthenticationError(403), "FORBIDDEN", 403],
    ["an unknown code", new AuthenticationError(401, { code: "mfa_required" }), "UNAUTHORIZED", 401],
    ["an unknown 404", new AuthenticationError(404), "NOT_FOUND", 404],
    ["an unknown 502", new AuthenticationError(502), "INTERNAL_ERROR", 500],
  ])("maps %s to %s", (_, error, errorCode, statusCode) => {
    const { problem } = toProblem(error);
    expect(problem).toMatchObject({ errorCode, statusCode });
  });

  it("never sends the package's own code", () => {
    const { problem } = toProblem(new AuthenticationError(401, { code: "missing_credentials" }));
    expect(JSON.stringify(problem)).not.toContain("missing_credentials");
  });

  it("keeps WWW-Authenticate on a 401", () => {
    const { headers } = toProblem(new AuthenticationError(401, { code: "missing_credentials", challenge: BEARER }));
    expect(headers).toEqual({ "WWW-Authenticate": BEARER });
  });

  it("drops a challenge on a non-401", () => {
    expect(mapAuthenticationError(new AuthenticationError(403, { challenge: BEARER }))).toEqual({
      error: expect.objectContaining({ code: "FORBIDDEN" }),
    });
  });

  it("turns details.retryAfter into Retry-After", () => {
    const { headers } = toProblem(
      new AuthenticationError(401, { code: "too_many_attempts", details: { retryAfter: 29.2 } }),
    );
    expect(headers).toEqual({ "Retry-After": "30" });
  });

  it("ignores errors that aren't the package's", () => {
    expect(mapAuthenticationError(Object.assign(new Error("x"), { status: 401 }))).toBeUndefined();
    expect(mapAuthenticationError(new HttpException("x", 401))).toBeUndefined();
    expect(mapAuthenticationError({ status: 401, code: "missing_credentials" })).toBeUndefined();
    expect(mapAuthenticationError("AuthenticationError")).toBeUndefined();
  });
});

import { HttpException } from "@nestjs/common";
import { AuthenticationError, RefreshTokenError } from "@nestjs/authentication";
import type { DefinedError } from "../error-definition.js";
import { errorForStatus, PlatformErrors } from "../platform-errors.js";
import type { ErrorMapper } from "./error-mapping.js";

/**
 * `@nestjs/authentication` refuses a request in one of three shapes:
 * - the guard, when no provider found credentials: Nest's `UnauthorizedException` (or
 *   `ForbiddenException`) with the package's code as `errorCode` (`missing_credentials`,
 *   `email_unverified`, `mfa_required`) and no cause;
 * - the guard, when a provider rejected the credentials: the same Nest exception, with the
 *   provider's `AuthenticationError` as its `cause`;
 * - a handler or a service it calls (`TokenService.refresh()`): the `AuthenticationError` itself.
 *
 * Over HTTP the guard has already set `WWW-Authenticate` on the response; it is set again here
 * from the error's `challenge` where there is one.
 */
const ERROR_BY_CODE: Readonly<Record<string, DefinedError>> = {
  missing_credentials: PlatformErrors.UNAUTHORIZED,
  invalid_token: PlatformErrors.INVALID_TOKEN,
  email_unverified: PlatformErrors.EMAIL_NOT_VERIFIED,
  too_many_attempts: PlatformErrors.TOO_MANY_REQUESTS,
};

/** Maps a package refusal to a Lanx code. The package's own code is never sent to clients. */
export const mapAuthenticationError: ErrorMapper = (exception) => {
  if (exception instanceof AuthenticationError) return fromAuthenticationError(exception);

  if (!(exception instanceof HttpException)) return undefined;
  if (exception.cause instanceof AuthenticationError) {
    return fromAuthenticationError(exception.cause, exception.getStatus());
  }
  const code = exception.errorCode;
  if (code && Object.hasOwn(ERROR_BY_CODE, code)) return { error: ERROR_BY_CODE[code]! };
  if (code === "mfa_required") return { error: PlatformErrors.UNAUTHORIZED };
  return undefined;
};

const fromAuthenticationError = (error: AuthenticationError, status: number = error.status) => {
  const headers: Record<string, string> = {};
  if (status === 401 && error.challenge) headers["WWW-Authenticate"] = error.challenge;
  const retryAfter = error.details?.["retryAfter"];
  if (typeof retryAfter === "number" && Number.isFinite(retryAfter)) {
    headers["Retry-After"] = String(Math.ceil(retryAfter));
  }

  const mapped = errorFor(error, status);
  return Object.keys(headers).length > 0 ? { error: mapped, headers } : { error: mapped };
};

const errorFor = (error: AuthenticationError, status: number): DefinedError => {
  if (error instanceof RefreshTokenError) return PlatformErrors.INVALID_TOKEN;

  const byCode = error.code ? ERROR_BY_CODE[error.code] : undefined;
  if (byCode) return byCode;

  if (status === 401) {
    // `JwtBearerProvider` rethrows every `JwtError` as a codeless `AuthenticationError` whose
    // message (and challenge's `error_description`) is the reason: "token expired", "invalid
    // signature", "unknown subject" (a deleted user), "malformed token".
    if (/expired/i.test(error.message) || /expired/i.test(error.challenge ?? "")) {
      return PlatformErrors.EXPIRED_TOKEN;
    }
    if (error.code === undefined && /error="invalid_token"/.test(error.challenge ?? "")) {
      return PlatformErrors.INVALID_TOKEN;
    }
    return PlatformErrors.UNAUTHORIZED;
  }
  // The package refuses cross-origin sign-in with a bare 403.
  if (status === 403) return PlatformErrors.FORBIDDEN;
  return errorForStatus(status);
};

import type { DefinedError } from "../error-definition.js";
import { errorForStatus, PlatformErrors } from "../platform-errors.js";
import type { ErrorMapper } from "./error-mapping.js";

/**
 * The shape of `@nestjs/authentication`'s errors: `AuthenticationError` (the base class) carries
 * `status`, and optionally `code`, `details` and `challenge` (the `WWW-Authenticate` value).
 *
 * The package isn't installed until 02-07, so errors are recognised by shape and class name.
 * 02-07 replaces this with `instanceof AuthenticationError`.
 */
interface AuthenticationErrorLike extends Error {
  readonly status: number;
  readonly code?: string;
  readonly errorCode?: string;
  readonly challenge?: string;
  readonly details?: { readonly retryAfter?: unknown };
}

const ERROR_BY_CODE: Readonly<Record<string, DefinedError>> = {
  missing_credentials: PlatformErrors.UNAUTHORIZED,
  invalid_token: PlatformErrors.INVALID_TOKEN,
  email_unverified: PlatformErrors.EMAIL_NOT_VERIFIED,
  too_many_attempts: PlatformErrors.TOO_MANY_REQUESTS,
};

/** Maps a package error to a Lanx code. The package's own code is never sent to clients. */
export const mapAuthenticationError: ErrorMapper = (exception) => {
  if (!isAuthenticationError(exception)) return undefined;

  const headers: Record<string, string> = {};
  if (exception.status === 401 && exception.challenge) {
    headers["WWW-Authenticate"] = exception.challenge;
  }
  const retryAfter = exception.details?.retryAfter;
  if (typeof retryAfter === "number" && Number.isFinite(retryAfter)) {
    headers["Retry-After"] = String(Math.ceil(retryAfter));
  }

  const error = errorFor(exception);
  return Object.keys(headers).length > 0 ? { error, headers } : { error };
};

const errorFor = (exception: AuthenticationErrorLike): DefinedError => {
  const classNames = classNamesOf(exception);

  // The package gives expiry no code of its own: it shows only in the message or the challenge.
  if (classNames.includes("JwtError")) {
    return isExpiry(exception) ? PlatformErrors.EXPIRED_TOKEN : PlatformErrors.INVALID_TOKEN;
  }
  if (classNames.includes("RefreshTokenError")) return PlatformErrors.INVALID_TOKEN;

  const code = exception.code ?? exception.errorCode;
  const byCode = code ? ERROR_BY_CODE[code] : undefined;
  if (byCode) return byCode;

  // The package refuses cross-origin sign-in with a bare 403.
  if (exception.status === 403) return PlatformErrors.FORBIDDEN;
  return errorForStatus(exception.status);
};

const isExpiry = (exception: AuthenticationErrorLike): boolean =>
  /expired/i.test(exception.message) || /expired/i.test(exception.challenge ?? "");

const classNamesOf = (value: object): string[] => {
  const names: string[] = [];
  for (let proto = Object.getPrototypeOf(value); proto && proto !== Object.prototype; ) {
    names.push(proto.constructor?.name);
    proto = Object.getPrototypeOf(proto);
  }
  return names;
};

const isAuthenticationError = (exception: unknown): exception is AuthenticationErrorLike =>
  exception instanceof Error &&
  Object.hasOwn(exception, "status") &&
  typeof (exception as { status?: unknown }).status === "number" &&
  classNamesOf(exception).includes("AuthenticationError");

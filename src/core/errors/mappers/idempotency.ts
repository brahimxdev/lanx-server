import { HttpException } from "@nestjs/common";
import { type IdempotencyErrorCode, IdempotencyStoreTimeoutError } from "@nestjs/idempotency";
import type { DefinedError } from "../error-definition.js";
import { PlatformErrors } from "../platform-errors.js";
import { type ErrorMapper, RETRY_LATER } from "./error-mapping.js";

/**
 * The package rejects with a plain `HttpException` whose body carries `code`. `IN_USE` also
 * gets `Retry-After`, which the package sets on the response itself and the filter keeps.
 * `IDEMPOTENCY_RECORD_UNREADABLE` (500) is left to the generic internal error.
 */
const ERROR_BY_CODE: Partial<Record<IdempotencyErrorCode, DefinedError>> = {
  IDEMPOTENCY_KEY_REQUIRED: PlatformErrors.IDEMPOTENCY_KEY_REQUIRED,
  IDEMPOTENCY_KEY_INVALID: PlatformErrors.IDEMPOTENCY_KEY_INVALID,
  IDEMPOTENCY_KEY_IN_USE: PlatformErrors.IDEMPOTENCY_KEY_IN_USE,
  IDEMPOTENCY_KEY_REUSED: PlatformErrors.IDEMPOTENCY_KEY_REUSED,
};

export const mapIdempotencyError: ErrorMapper = (exception) => {
  // The store didn't answer within `storeTimeout`: Postgres is slow or down.
  if (exception instanceof IdempotencyStoreTimeoutError) {
    return { error: PlatformErrors.SERVICE_UNAVAILABLE, headers: RETRY_LATER };
  }
  if (!(exception instanceof HttpException)) return undefined;

  const body = exception.getResponse();
  if (typeof body !== "object" || body === null || !("code" in body)) return undefined;
  const { code } = body;
  if (typeof code !== "string" || !Object.hasOwn(ERROR_BY_CODE, code)) return undefined;

  const error = ERROR_BY_CODE[code as IdempotencyErrorCode];
  return error ? { error } : undefined;
};

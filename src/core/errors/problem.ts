import { HttpException } from "@nestjs/common";
import { AppException } from "./app-exception.js";
import { type DefinedError, errorTypeUri } from "./error-definition.js";
import { mapAuthenticationError } from "./mappers/authentication.js";
import { mapDatabaseError } from "./mappers/database.js";
import { mapIdempotencyError } from "./mappers/idempotency.js";
import type { ErrorMapper } from "./mappers/error-mapping.js";
import { mapQueueError } from "./mappers/queue.js";
import { mapStorageError } from "./mappers/storage.js";
import { errorForStatus, PlatformErrors } from "./platform-errors.js";

/** The problem body derived from an error, before request-specific members are added. */
export interface ProblemBody {
  readonly success: false;
  readonly type: string;
  readonly errorCode: string;
  readonly title: string;
  readonly statusCode: number;
  readonly detail: string;
  readonly [extension: string]: unknown;
}

/** RFC 9457 problem details, as this API sends them. */
export interface ProblemDetails extends ProblemBody {
  readonly instance: string;
  readonly requestId: string;
}

export interface NormalizedError {
  readonly problem: ProblemBody;
  readonly log: boolean;
  /** Extra response headers, e.g. `Retry-After` on a 503. */
  readonly headers?: Readonly<Record<string, string>>;
}

/** Errors from the NodeAdapter body parser: plain `Error`s with `status` and `type`. */
interface BodyParserError extends Error {
  readonly status: number;
  readonly type: string;
}

const BODY_PARSER_ERRORS: Readonly<Record<string, DefinedError>> = {
  "entity.parse.failed": PlatformErrors.MALFORMED_REQUEST,
  "entity.too.large": PlatformErrors.PAYLOAD_TOO_LARGE,
};

/** Infrastructure errors with a known client-facing meaning, checked in order. */
const INFRA_MAPPERS: readonly ErrorMapper[] = [
  mapDatabaseError,
  mapStorageError,
  mapQueueError,
  mapAuthenticationError,
  mapIdempotencyError,
];

/** Maps anything thrown during a request to the problem body the client receives. */
export const toProblem = (exception: unknown): NormalizedError => {
  if (exception instanceof AppException) {
    return build(exception, exception.status, exception.detail, exception.extensions);
  }

  // The NodeAdapter wraps body-parser errors in an HttpException, keeping the original as `cause`.
  const parserError = isBodyParserError(exception)
    ? exception
    : exception instanceof HttpException && isBodyParserError(exception.cause)
      ? exception.cause
      : undefined;
  if (parserError) {
    const error = BODY_PARSER_ERRORS[parserError.type] ?? errorForStatus(parserError.status);
    return build(error, parserError.status);
  }

  for (const map of INFRA_MAPPERS) {
    const mapped = map(exception);
    if (!mapped) continue;
    const normalized = build(mapped.error, mapped.error.status);
    return mapped.headers ? { ...normalized, headers: mapped.headers } : normalized;
  }

  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    // 5xx messages are internal; the client only gets the generic detail.
    const detail = status < 500 ? httpExceptionDetail(exception) : undefined;
    return build(errorForStatus(status), status, detail);
  }

  return build(PlatformErrors.INTERNAL_ERROR, PlatformErrors.INTERNAL_ERROR.status);
};

const build = (
  error: Pick<DefinedError, "code" | "title" | "detail">,
  status: number,
  detail?: string,
  extensions?: Record<string, unknown>,
): NormalizedError => ({
  problem: {
    ...extensions,
    success: false,
    type: errorTypeUri(error.code),
    errorCode: error.code,
    title: error.title,
    statusCode: status,
    detail: detail ?? error.detail,
  },
  log: status >= 500,
});

const httpExceptionDetail = (exception: HttpException): string | undefined => {
  const body = exception.getResponse();
  if (typeof body === "string") return body;
  if (typeof body === "object" && body !== null && "error" in body && "message" in body) {
    const { message } = body;
    if (typeof message === "string") return message;
  }
  return undefined;
};

const isBodyParserError = (exception: unknown): exception is BodyParserError =>
  exception instanceof Error &&
  "status" in exception &&
  typeof exception.status === "number" &&
  exception.status >= 400 &&
  exception.status < 600 &&
  "type" in exception &&
  typeof exception.type === "string";

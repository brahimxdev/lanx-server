import { HttpException } from "@nestjs/common";
import { AppException } from "./app-exception.js";
import { mapDatabaseError } from "./database.js";
import { codeForStatus, type ErrorCode, ERRORS, errorTypeUri } from "./error-codes.js";

/** The problem body derived from an error, before request-specific members are added. */
export interface ProblemBody {
  readonly success: false;
  readonly type: string;
  readonly errorCode: ErrorCode;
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

const BODY_PARSER_CODES: Readonly<Record<string, ErrorCode>> = {
  "entity.parse.failed": "MALFORMED_REQUEST",
  "entity.too.large": "PAYLOAD_TOO_LARGE",
};

/** Maps anything thrown during a request to the problem body the client receives. */
export function toProblem(exception: unknown): NormalizedError {
  if (exception instanceof AppException) {
    return build(exception.code, exception.status, exception.detail, exception.extensions);
  }

  // The NodeAdapter wraps body-parser errors in an HttpException, keeping the original as `cause`.
  const parserError = isBodyParserError(exception)
    ? exception
    : exception instanceof HttpException && isBodyParserError(exception.cause)
      ? exception.cause
      : undefined;
  if (parserError) {
    const code = BODY_PARSER_CODES[parserError.type] ?? codeForStatus(parserError.status);
    return build(code, parserError.status);
  }

  const dbError = mapDatabaseError(exception);
  if (dbError) {
    const normalized = build(dbError.code, ERRORS[dbError.code].status);
    return dbError.headers ? { ...normalized, headers: dbError.headers } : normalized;
  }

  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    // 5xx messages are internal; the client only gets the generic detail.
    const detail = status < 500 ? httpExceptionDetail(exception) : undefined;
    return build(codeForStatus(status), status, detail);
  }

  return build("INTERNAL_ERROR", ERRORS.INTERNAL_ERROR.status);
}

const build = (
  code: ErrorCode,
  status: number,
  detail?: string,
  extensions?: Record<string, unknown>,
): NormalizedError => {
  const def = ERRORS[code];
  return {
    problem: {
      ...extensions,
      success: false,
      type: errorTypeUri(code),
      errorCode: code,
      title: def.title,
      statusCode: status,
      detail: detail ?? def.detail,
    },
    log: status >= 500,
  };
};

const httpExceptionDetail = (exception: HttpException): string | undefined => {
  const body = exception.getResponse();
  if (typeof body === "string") return body;
  if (typeof body === "object" && body !== null && "error" in body && "message" in body) {
    const { message } = body;
    if (typeof message === "string") return message;
  }
  return undefined;
};

const isBodyParserError = (exception: unknown): exception is BodyParserError => {
  return (
    exception instanceof Error &&
    "status" in exception &&
    typeof exception.status === "number" &&
    exception.status >= 400 &&
    exception.status < 600 &&
    "type" in exception &&
    typeof exception.type === "string"
  );
};

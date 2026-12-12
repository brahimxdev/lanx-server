import { type DefinedError, defineErrors } from "./error-definition.js";

/** Codes owned by the platform. Module codes live in each module's `<module>.errors.ts`. */
export const PlatformErrors = defineErrors({
  // Request
  BAD_REQUEST: { status: 400, title: "Bad request", detail: "The request could not be processed." },
  MALFORMED_REQUEST: {
    status: 400,
    title: "Malformed request",
    detail: "The request body is not valid JSON.",
  },
  INVALID_CURSOR: {
    status: 400,
    title: "Invalid cursor",
    detail: "Use the nextCursor value from a previous response.",
  },
  METHOD_NOT_ALLOWED: {
    status: 405,
    title: "Method not allowed",
    detail: "This endpoint does not support the request method.",
  },
  PAYLOAD_TOO_LARGE: {
    status: 413,
    title: "Payload too large",
    detail: "The request body is larger than 1 MB.",
  },
  UNSUPPORTED_MEDIA_TYPE: {
    status: 415,
    title: "Unsupported media type",
    detail: "Send the request body as application/json.",
  },
  VALIDATION_FAILED: {
    status: 422,
    title: "Validation failed",
    detail: "One or more fields are invalid.",
  },
  TOO_MANY_REQUESTS: {
    status: 429,
    title: "Too many requests",
    detail: "Slow down and retry later.",
  },
  INTERNAL_ERROR: {
    status: 500,
    title: "Internal server error",
    detail: "Quote the requestId if you contact support.",
  },
  SERVICE_UNAVAILABLE: {
    status: 503,
    title: "Service unavailable",
    detail: "The service is temporarily unavailable. Retry later.",
  },

  // Auth
  UNAUTHORIZED: { status: 401, title: "Unauthorized", detail: "Authentication is required." },
  INVALID_CREDENTIALS: {
    status: 401,
    title: "Invalid credentials",
    detail: "Email or password is incorrect.",
  },
  INVALID_TOKEN: { status: 401, title: "Invalid token", detail: "The access token is invalid." },
  EXPIRED_TOKEN: { status: 401, title: "Expired token", detail: "The access token has expired." },
  EMAIL_NOT_VERIFIED: {
    status: 403,
    title: "Email not verified",
    detail: "Verify your email to continue.",
  },
  FORBIDDEN: { status: 403, title: "Forbidden", detail: "You don't have access to this resource." },

  // Idempotency (`@nestjs/idempotency`, mapped in mappers/idempotency.ts)
  IDEMPOTENCY_KEY_REQUIRED: {
    status: 400,
    title: "Idempotency key required",
    detail: "Send an Idempotency-Key header with this request.",
  },
  IDEMPOTENCY_KEY_INVALID: {
    status: 400,
    title: "Invalid idempotency key",
    detail: "The Idempotency-Key must be 1 to 255 printable ASCII characters.",
  },
  IDEMPOTENCY_KEY_IN_USE: {
    status: 409,
    title: "Idempotency key in use",
    detail: "A request with this Idempotency-Key is still being processed. Retry later.",
  },
  IDEMPOTENCY_KEY_REUSED: {
    status: 422,
    title: "Idempotency key reused",
    detail: "This Idempotency-Key was already used for a different request.",
  },

  // Resources
  NOT_FOUND: { status: 404, title: "Not found", detail: "The requested resource does not exist." },
  ALREADY_EXISTS: {
    status: 409,
    title: "Already exists",
    detail: "A resource with these values already exists.",
  },
  CONFLICT: {
    status: 409,
    title: "Conflict",
    detail: "The request conflicts with the current state of the resource.",
  },
});

const ERROR_BY_STATUS: Readonly<Record<number, DefinedError>> = {
  400: PlatformErrors.BAD_REQUEST,
  401: PlatformErrors.UNAUTHORIZED,
  403: PlatformErrors.FORBIDDEN,
  404: PlatformErrors.NOT_FOUND,
  405: PlatformErrors.METHOD_NOT_ALLOWED,
  409: PlatformErrors.CONFLICT,
  413: PlatformErrors.PAYLOAD_TOO_LARGE,
  415: PlatformErrors.UNSUPPORTED_MEDIA_TYPE,
  422: PlatformErrors.VALIDATION_FAILED,
  429: PlatformErrors.TOO_MANY_REQUESTS,
  503: PlatformErrors.SERVICE_UNAVAILABLE,
};

/** The generic platform error for an HTTP status, for errors that don't carry their own code. */
export const errorForStatus = (status: number): DefinedError =>
  ERROR_BY_STATUS[status] ??
  (status >= 400 && status < 500 ? PlatformErrors.BAD_REQUEST : PlatformErrors.INTERNAL_ERROR);

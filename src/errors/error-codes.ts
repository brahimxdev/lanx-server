export interface ErrorDefinition {
  readonly status: number;
  readonly title: string;
  readonly detail: string; // default only, can be overridden per throw
}

export const ERRORS = {
  // Platform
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
  // ...INVALID_CODE, EXPIRED_CODE, CODE_ALREADY_USED, etc.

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
} as const satisfies Record<string, ErrorDefinition>;

export type ErrorCode = keyof typeof ERRORS;

export const errorTypeUri = (code: ErrorCode) =>
  `https://docs.lanx.app/errors/${code.toLowerCase().replaceAll("_", "-")}`;

const CODE_BY_STATUS: Readonly<Record<number, ErrorCode>> = {
  400: "BAD_REQUEST",
  401: "UNAUTHORIZED",
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  405: "METHOD_NOT_ALLOWED",
  409: "CONFLICT",
  413: "PAYLOAD_TOO_LARGE",
  415: "UNSUPPORTED_MEDIA_TYPE",
  422: "VALIDATION_FAILED",
  429: "TOO_MANY_REQUESTS",
  503: "SERVICE_UNAVAILABLE",
};

/** The generic code for an HTTP status, for errors that don't carry their own code. */
export const codeForStatus = (status: number): ErrorCode =>
  CODE_BY_STATUS[status] ?? (status >= 400 && status < 500 ? "BAD_REQUEST" : "INTERNAL_ERROR");

import { type ErrorCode, ERRORS } from "./error-codes.js";

export interface AppExceptionOptions {
  readonly detail?: string;
  readonly extensions?: Record<string, unknown>;
  readonly cause?: unknown;
}


export class AppException extends Error {
  override readonly name = "AppException";
  readonly detail: string | undefined;
  readonly extensions: Record<string, unknown> | undefined;

  constructor(
    readonly code: ErrorCode,
    options: AppExceptionOptions = {},
  ) {
    super(options.detail ?? ERRORS[code].detail, { cause: options.cause });
    this.detail = options.detail;
    this.extensions = options.extensions;
  }

  get status(): number {
    return ERRORS[this.code].status;
  }
}

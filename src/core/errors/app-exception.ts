import type { DefinedError } from "./error-definition.js";

export interface AppExceptionOptions {
  readonly detail?: string;
  readonly extensions?: Record<string, unknown>;
  readonly headers?: Readonly<Record<string, string>>;
  readonly cause?: unknown;
}

export class AppException extends Error {
  override readonly name = "AppException";
  readonly code: string;
  readonly status: number;
  readonly title: string;
  readonly detail: string;
  readonly extensions: Record<string, unknown> | undefined;
  readonly headers: Readonly<Record<string, string>> | undefined;

  constructor(definition: DefinedError, options: AppExceptionOptions = {}) {
    const detail = options.detail ?? definition.detail;
    super(detail, { cause: options.cause });
    this.code = definition.code;
    this.status = definition.status;
    this.title = definition.title;
    this.detail = detail;
    this.extensions = options.extensions;
    this.headers = options.headers;
  }
}

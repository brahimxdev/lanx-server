import type { DefinedError } from "./error-definition.js";

export interface AppExceptionOptions {
  /** Replaces the definition's default detail. Shown to the client. */
  readonly detail?: string;
  /** Extra members added to the problem body (e.g. validation `errors`). */
  readonly extensions?: Record<string, unknown>;
  readonly cause?: unknown;
}

/**
 * An expected failure with a stable code. Pass a definition from `PlatformErrors`
 * or from a module's `<module>.errors.ts`: `throw new AppException(InvoicesErrors.INVOICE_NOT_EDITABLE)`.
 */
export class AppException extends Error {
  override readonly name = "AppException";
  readonly code: string;
  readonly status: number;
  readonly title: string;
  readonly detail: string;
  readonly extensions: Record<string, unknown> | undefined;

  constructor(definition: DefinedError, options: AppExceptionOptions = {}) {
    const detail = options.detail ?? definition.detail;
    super(detail, { cause: options.cause });
    this.code = definition.code;
    this.status = definition.status;
    this.title = definition.title;
    this.detail = detail;
    this.extensions = options.extensions;
  }
}

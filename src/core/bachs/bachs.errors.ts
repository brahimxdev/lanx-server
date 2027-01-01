export interface BachsErrorContext {
  /** Method and path template, without ids. */
  readonly operation: string;
  readonly status?: number | undefined;
  readonly errorCode?: string | undefined;
  readonly requestId?: string | undefined;
  readonly retryAfterSeconds?: number | undefined;
}

const describe = (summary: string, context: BachsErrorContext): string => {
  const details = [
    context.status !== undefined && `status=${context.status}`,
    context.errorCode !== undefined && `errorCode=${context.errorCode}`,
    context.requestId !== undefined && `bachsRequestId=${context.requestId}`,
  ].filter((detail) => detail !== false);
  return [`${summary}: ${context.operation}`, ...details].join(" ");
};

export abstract class BachsError extends Error {
  readonly operation: string;
  readonly status: number | undefined;
  readonly errorCode: string | undefined;
  readonly requestId: string | undefined;
  readonly retryAfterSeconds: number | undefined;

  constructor(summary: string, context: BachsErrorContext, options?: ErrorOptions) {
    super(describe(summary, context), options);
    this.operation = context.operation;
    this.status = context.status;
    this.errorCode = context.errorCode;
    this.requestId = context.requestId;
    this.retryAfterSeconds = context.retryAfterSeconds;
  }
}

export class BachsRequestRefusedError extends BachsError {
  override readonly name = "BachsRequestRefusedError";

  constructor(context: BachsErrorContext) {
    super("Bachs refused the request", context);
  }
}

export class BachsUnavailableError extends BachsError {
  override readonly name = "BachsUnavailableError";

  constructor(context: BachsErrorContext, options?: ErrorOptions) {
    super("Bachs is unavailable", context, options);
  }
}

/** The write may have taken effect: repeat it only with the same idempotency key and body. */
export class BachsOutcomeUnknownError extends BachsError {
  override readonly name = "BachsOutcomeUnknownError";

  constructor(context: BachsErrorContext, options?: ErrorOptions) {
    super("The outcome of a Bachs write is unknown", context, options);
  }
}

export class BachsUnexpectedResponseError extends BachsError {
  override readonly name = "BachsUnexpectedResponseError";

  constructor(context: BachsErrorContext, reason: string) {
    super(`Bachs sent an unexpected response (${reason})`, context);
  }
}

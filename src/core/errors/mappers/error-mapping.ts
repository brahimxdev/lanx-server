import type { DefinedError } from "../error-definition.js";

export interface ErrorMapping {
  readonly error: DefinedError;
  readonly headers?: Readonly<Record<string, string>>;
}

export type ErrorMapper = (exception: unknown) => ErrorMapping | undefined;

export const RETRY_LATER = { "Retry-After": "5" } as const;

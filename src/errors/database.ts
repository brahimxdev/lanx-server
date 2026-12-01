import {
  isDatabaseUnavailable,
  isForeignKeyViolation,
  isQueryTimeout,
  isUniqueViolation,
} from "@/core/database/errors/pg-errors.js";
import type { ErrorCode } from "./error-codes.js";

export interface DatabaseErrorMapping {
  readonly code: ErrorCode;
  readonly headers?: Readonly<Record<string, string>>;
}

const RETRY_LATER = { "Retry-After": "5" } as const;

export const mapDatabaseError = (exception: unknown): DatabaseErrorMapping | undefined => {
  if (isDatabaseUnavailable(exception) || isQueryTimeout(exception)) {
    return { code: "SERVICE_UNAVAILABLE", headers: RETRY_LATER };
  }
  if (isUniqueViolation(exception)) return { code: "ALREADY_EXISTS" };
  if (isForeignKeyViolation(exception)) return { code: "CONFLICT" };
  return undefined;
};

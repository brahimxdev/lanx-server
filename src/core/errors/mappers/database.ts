import {
  isDatabaseUnavailable,
  isForeignKeyViolation,
  isQueryTimeout,
  isUniqueViolation,
} from "@/core/database/errors/pg-errors.js";
import { PlatformErrors } from "../platform-errors.js";
import { type ErrorMapper, RETRY_LATER } from "./error-mapping.js";

export const mapDatabaseError: ErrorMapper = (exception) => {
  if (isDatabaseUnavailable(exception) || isQueryTimeout(exception)) {
    return { error: PlatformErrors.SERVICE_UNAVAILABLE, headers: RETRY_LATER };
  }
  if (isUniqueViolation(exception)) return { error: PlatformErrors.ALREADY_EXISTS };
  if (isForeignKeyViolation(exception)) return { error: PlatformErrors.CONFLICT };
  return undefined;
};

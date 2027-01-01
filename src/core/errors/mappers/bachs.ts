import { BachsOutcomeUnknownError, BachsUnavailableError } from "@/core/bachs/bachs.errors.js";
import { PlatformErrors } from "../platform-errors.js";
import type { ErrorMapper } from "./error-mapping.js";

export const mapBachsError: ErrorMapper = (exception) => {
  if (!(
    exception instanceof BachsUnavailableError || exception instanceof BachsOutcomeUnknownError
  )) {
    return undefined;
  }
  return {
    error: PlatformErrors.SERVICE_UNAVAILABLE,
    ...(exception.retryAfterSeconds !== undefined && {
      headers: { "Retry-After": String(exception.retryAfterSeconds) },
    }),
  };
};

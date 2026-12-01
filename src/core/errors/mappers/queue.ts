import { QueueUnavailableError } from "@/core/queues/queue-unavailable-error.js";
import { PlatformErrors } from "../platform-errors.js";
import { type ErrorMapper, RETRY_LATER } from "./error-mapping.js";

export const mapQueueError: ErrorMapper = (exception) =>
  exception instanceof QueueUnavailableError
    ? { error: PlatformErrors.SERVICE_UNAVAILABLE, headers: RETRY_LATER }
    : undefined;

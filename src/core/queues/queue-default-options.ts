import type { DefaultJobOptions } from "bullmq";

const HOUR_SECONDS = 60 * 60;

export const QUEUE_PREFIX = "lanx";
export const QUEUE_READY_TIMEOUT_MS = 2_000;
export const QUEUE_CONNECT_TIMEOUT_MS = 1_000;
export const QUEUE_ERROR_LOG_INTERVAL_MS = 5_000;
export const DEFAULT_JOB_TIMEOUT_MS = 60_000;
export const COMPLETED_JOB_TTL_MS = 7 * 24 * HOUR_SECONDS * 1000;

export const DEFAULT_JOB_OPTIONS: DefaultJobOptions = {
  attempts: 3,
  backoff: { type: "exponential", delay: 1000 },
  removeOnComplete: { age: 24 * HOUR_SECONDS },
  removeOnFail: { age: 7 * 24 * HOUR_SECONDS },
};

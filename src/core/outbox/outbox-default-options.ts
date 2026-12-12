import type { OutboxRelayOptions, OutboxRetryOptions } from "@nestjs/outbox";

const DAY_MS = 24 * 60 * 60 * 1000;

export const OUTBOX_RELAY_OPTIONS = {
  pollInterval: "1s",
  lease: "30s",
  publishTimeout: "5s",
} as const satisfies OutboxRelayOptions;

export const OUTBOX_RETRY_OPTIONS = {
  attempts: 20,
  backoff: { delay: "1s", factor: 2, maxDelay: "5m" },
} as const satisfies OutboxRetryOptions;

export const DEAD_LETTER_RETENTION_MS = 30 * DAY_MS;

export const INBOX_RETENTION_MS = 60 * DAY_MS;

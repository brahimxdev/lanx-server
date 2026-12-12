import { z } from "zod";
import { defineQueue } from "@/core/queues/index.js";

export const outboxMaintenanceQueue = defineQueue({
  name: "outbox-maintenance",
  jobs: {
    prune: z.object({}),
  },
  timeoutMs: 5 * 60_000,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: "exponential", delay: 60_000 },
  },
});

export type OutboxMaintenanceQueue = typeof outboxMaintenanceQueue;

export interface OutboxPruneResult {
  inboxEntries: number;
  deadLetters: number;
}

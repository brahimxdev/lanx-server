import { z } from "zod";
import { defineQueue } from "@/core/queues/index.js";

export const idempotencyMaintenanceQueue = defineQueue({
  name: "idempotency-maintenance",
  jobs: {
    prune: z.object({}),
  },
  timeoutMs: 5 * 60_000,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: "exponential", delay: 60_000 },
  },
});

export type IdempotencyMaintenanceQueue = typeof idempotencyMaintenanceQueue;

export interface IdempotencyPruneResult {
  deleted: number;
}

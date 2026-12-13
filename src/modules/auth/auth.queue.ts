import { z } from "zod";
import { defineQueue } from "@/core/queues/index.js";

export const authMaintenanceQueue = defineQueue({
  name: "auth-maintenance",
  jobs: {
    "prune-expired": z.object({}),
  },
  timeoutMs: 5 * 60_000,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: "exponential", delay: 60_000 },
  },
});

export type AuthMaintenanceQueue = typeof authMaintenanceQueue;

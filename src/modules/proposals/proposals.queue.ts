import { z } from "zod";
import { defineQueue } from "@/core/queues/index.js";

export const proposalsMaintenanceQueue = defineQueue({
  name: "proposals-maintenance",
  jobs: {
    "expire-sent": z.object({}),
  },
  timeoutMs: 5 * 60_000,
  defaultJobOptions: { attempts: 3, backoff: { type: "exponential", delay: 60_000 } },
});

export type ProposalsMaintenanceQueue = typeof proposalsMaintenanceQueue;

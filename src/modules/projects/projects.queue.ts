import { z } from "zod";
import { defineQueue } from "@/core/queues/index.js";

export const projectsMaintenanceQueue = defineQueue({
  name: "projects-maintenance",
  jobs: {
    "reconcile-contracts": z.object({}),
  },
  timeoutMs: 5 * 60_000,
  defaultJobOptions: { attempts: 3, backoff: { type: "exponential", delay: 60_000 } },
});

export type ProjectsMaintenanceQueue = typeof projectsMaintenanceQueue;

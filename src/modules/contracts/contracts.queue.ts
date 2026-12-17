import { z } from "zod";
import { defineQueue } from "@/core/queues/index.js";

const SEVEN_DAYS_SECONDS = 7 * 24 * 60 * 60;

export const contractsQueue = defineQueue({
  name: "contracts",
  jobs: {
    "render-signed-pdf": z.object({ contractId: z.uuid() }),
  },
  timeoutMs: 2 * 60_000,
  defaultJobOptions: {
    attempts: 5,
    backoff: { type: "exponential", delay: 30_000 },
    // Kept so reconcile's re-add with the same jobId is ignored instead of looping a broken render.
    removeOnFail: { age: SEVEN_DAYS_SECONDS },
  },
});

export type ContractsQueue = typeof contractsQueue;

export const contractsMaintenanceQueue = defineQueue({
  name: "contracts-maintenance",
  jobs: {
    "reconcile-pdf": z.object({}),
  },
  timeoutMs: 5 * 60_000,
  defaultJobOptions: { attempts: 3, backoff: { type: "exponential", delay: 60_000 } },
});

export type ContractsMaintenanceQueue = typeof contractsMaintenanceQueue;

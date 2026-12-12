import { z } from "zod";
import { defineQueue } from "@/core/queues/index.js";

export const filesQueue = defineQueue({
  name: "files",
  jobs: { "process-file": z.object({ fileId: z.uuid() }) },
  defaultJobOptions: {
    attempts: 5,
    backoff: { type: "exponential", delay: 5_000 },
    removeOnFail: true,
  },
});

export type FilesQueue = typeof filesQueue;

export const filesMaintenanceQueue = defineQueue({
  name: "files-maintenance",
  jobs: {
    "expire-pending": z.object({}),
    "reconcile-processing": z.object({}),
    "cleanup-orphans": z.object({}),
    "purge-deleted": z.object({}),
  },
  timeoutMs: 5 * 60_000,
  defaultJobOptions: { attempts: 3, backoff: { type: "exponential", delay: 60_000 } },
});

export type FilesMaintenanceQueue = typeof filesMaintenanceQueue;

import { z } from "zod";
import { defineQueue } from "@/core/queues/index.js";

export const invoicingMaintenanceQueue = defineQueue({
  name: "invoicing-maintenance",
  jobs: {
    "draft-due-milestones": z.object({}),
    "draft-completed-milestones": z.object({}),
  },
  timeoutMs: 5 * 60_000,
  defaultJobOptions: { attempts: 3, backoff: { type: "exponential", delay: 60_000 } },
});

export type InvoicingMaintenanceQueue = typeof invoicingMaintenanceQueue;

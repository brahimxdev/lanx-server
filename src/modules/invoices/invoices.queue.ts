import { z } from "zod";
import { defineQueue } from "@/core/queues/index.js";

const SEVEN_DAYS_SECONDS = 7 * 24 * 60 * 60;

export const invoicingQueue = defineQueue({
  name: "invoicing",
  jobs: {
    "render-invoice-pdf": z.object({ invoiceId: z.uuid() }),
  },
  timeoutMs: 2 * 60_000,
  defaultJobOptions: {
    attempts: 5,
    backoff: { type: "exponential", delay: 30_000 },
    // Kept so reconcile's re-add with the same jobId is ignored instead of looping a broken render.
    removeOnFail: { age: SEVEN_DAYS_SECONDS },
  },
});

export type InvoicingQueue = typeof invoicingQueue;

export const invoicingMaintenanceQueue = defineQueue({
  name: "invoicing-maintenance",
  jobs: {
    "draft-due-milestones": z.object({}),
    "draft-completed-milestones": z.object({}),
    "reconcile-pdf": z.object({}),
  },
  timeoutMs: 5 * 60_000,
  defaultJobOptions: { attempts: 3, backoff: { type: "exponential", delay: 60_000 } },
});

export type InvoicingMaintenanceQueue = typeof invoicingMaintenanceQueue;

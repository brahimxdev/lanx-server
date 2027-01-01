import { z } from "zod";
import { defineQueue } from "@/core/queues/index.js";
import { WEBHOOK_EVENT_TYPES } from "./domain/webhook-event.js";

const SEVEN_DAYS_SECONDS = 7 * 24 * 60 * 60;

export const paymentsSyncQueue = defineQueue({
  name: "payments-sync",
  jobs: {
    "process-webhook-event": z.object({
      eventId: z.string().min(1),
      type: z.enum(WEBHOOK_EVENT_TYPES),
      accountId: z.string().min(1),
      objectId: z.string().min(1),
    }),
  },
  timeoutMs: 60_000,
  defaultJobOptions: {
    attempts: 8,
    backoff: { type: "exponential", delay: 10_000 },
    removeOnFail: { age: SEVEN_DAYS_SECONDS },
  },
});

export type PaymentsSyncQueue = typeof paymentsSyncQueue;

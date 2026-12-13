import { z } from "zod";
import { defineQueue } from "@/core/queues/index.js";

const HOUR_SECONDS = 60 * 60;

const recipient = z.string().trim().toLowerCase().pipe(z.email());

export const mailQueue = defineQueue({
  name: "mail",
  jobs: {
    "send-welcome": z.object({
      to: recipient,
      name: z.string().trim().min(1).max(100),
    }),
    "send-account-exists": z.object({
      to: recipient,
    }),
    "send-verify-email": z.object({
      to: recipient,
      name: z.string().trim().min(1).max(100),
      url: z.url(),
    }),
    "send-password-reset": z.object({
      to: recipient,
      url: z.url(),
    }),
  },
  timeoutMs: 30_000,
  defaultJobOptions: {
    attempts: 8,
    backoff: { type: "exponential", delay: 5_000 },
    removeOnComplete: { age: 24 * HOUR_SECONDS },
  },
});

export type MailQueue = typeof mailQueue;

export interface MailJobResult {
  providerMessageId: string | null;
}

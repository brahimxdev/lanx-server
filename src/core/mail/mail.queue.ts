import { z } from "zod";
import { defineQueue } from "@/core/queues/index.js";
import { CURRENCY_CODES } from "@/core/reference/index.js";

const HOUR_SECONDS = 60 * 60;

const recipient = z.string().trim().toLowerCase().pipe(z.email());
const confirmationCode = z.string().regex(/^\d{6}$/);

const envelope = z.object({
  replyTo: recipient.optional(),
  fromName: z.string().trim().min(1).max(100).optional(),
  attachments: z
    .array(z.strictObject({ fileId: z.uuid(), fileName: z.string().trim().min(1).max(255) }))
    .max(3)
    .optional(),
});

export const mailQueue = defineQueue({
  name: "mail",
  jobs: {
    "send-welcome": envelope.extend({
      to: recipient,
      name: z.string().trim().min(1).max(100),
    }),
    "send-account-exists": envelope.extend({
      to: recipient,
    }),
    "send-verify-email": envelope.extend({
      to: recipient,
      name: z.string().trim().min(1).max(100),
      url: z.url(),
      code: confirmationCode,
    }),
    "send-password-reset": envelope.extend({
      to: recipient,
      url: z.url(),
      code: confirmationCode,
    }),
    "send-proposal": envelope.extend({
      to: recipient,
      businessName: z.string().min(1),
      title: z.string().min(1),
      number: z.string().min(1),
      total: z.string().min(1),
      validUntil: z.string().min(1).nullable(),
      url: z.url(),
    }),
    "send-proposal-accepted": envelope.extend({
      to: recipient,
      clientName: z.string().min(1),
      title: z.string().min(1),
      number: z.string().min(1),
      acceptedByName: z.string().min(1),
      acceptedAt: z.string().min(1),
      total: z.string().min(1),
      url: z.url(),
    }),
    "send-proposal-declined": envelope.extend({
      to: recipient,
      clientName: z.string().min(1),
      title: z.string().min(1),
      number: z.string().min(1),
      reason: z.string().min(1).nullable(),
      url: z.url(),
    }),
    "send-contract": envelope.extend({
      to: recipient,
      businessName: z.string().min(1),
      ownerName: z.string().min(1),
      number: z.string().min(1),
      title: z.string().min(1),
      totalAmount: z.number().int().min(0),
      currency: z.enum(CURRENCY_CODES),
      url: z.url(),
    }),
    "send-contract-signed": envelope.extend({
      to: recipient,
      recipient: z.enum(["owner", "client"]),
      number: z.string().min(1),
      title: z.string().min(1),
      clientName: z.string().min(1),
      signedByName: z.string().min(1),
      signedAt: z.iso.datetime(),
      timezone: z.string().min(1),
      url: z.url(),
    }),
    "send-invoice": envelope.extend({
      to: recipient,
      businessName: z.string().min(1),
      number: z.string().min(1),
      amountDue: z.number().int().min(0),
      currency: z.enum(CURRENCY_CODES),
      dueOn: z.iso.date(),
      url: z.url(),
    }),
    "send-invoice-drafted": envelope.extend({
      to: recipient,
      number: z.string().min(1),
      milestoneTitle: z.string().min(1),
      clientName: z.string().min(1),
      total: z.number().int().min(0),
      currency: z.enum(CURRENCY_CODES),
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

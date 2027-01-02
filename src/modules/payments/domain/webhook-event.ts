import { z } from "zod";

export const WEBHOOK_EVENT_TYPES = [
  "collection.succeeded",
  "collection.underpaid",
  "collection.failed",
  "refund.created",
  "refund.paid",
  "refund.failed",
  "checkout.completed",
  "checkout.expired",
  "dispute.created",
  "dispute.updated",
  "dispute.won",
  "dispute.lost",
  "account.updated",
  "capability.updated",
] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

export interface WebhookJob {
  eventId: string;
  type: WebhookEventType;
  accountId: string;
  objectId: string;
}

const objectId = z.string().min(1);

const envelopeSchema = z.object({
  // Becomes the job's key: an id the queue refuses would fail on every delivery.
  id: z.string().regex(/^[\w.@-]{1,200}$/),
  type: z.enum(WEBHOOK_EVENT_TYPES),
  account: objectId,
  data: z.unknown(),
});

const DATA_ID_FIELDS: Readonly<Record<string, string>> = {
  collection: "charge_id",
  refund: "charge_id",
  checkout: "checkout_id",
  dispute: "dispute_id",
};

/** Null for an event we don't handle, or one without the ids the worker needs. */
export const jobFor = (event: unknown): WebhookJob | null => {
  const envelope = envelopeSchema.safeParse(event);
  if (!envelope.success) return null;
  const { id, type, account, data } = envelope.data;

  const field = DATA_ID_FIELDS[type.slice(0, type.indexOf("."))];
  if (field === undefined) return { eventId: id, type, accountId: account, objectId: account };

  const ids = z.object({ [field]: objectId }).safeParse(data);
  const dataId = ids.data?.[field];
  return dataId === undefined ? null : { eventId: id, type, accountId: account, objectId: dataId };
};

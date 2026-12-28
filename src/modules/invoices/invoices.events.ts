import { z } from "zod";
import { defineTopic, type TopicPayload } from "@/core/outbox/index.js";

export const invoiceDrafted = defineTopic({
  name: "invoice.drafted",
  payload: z.object({ invoiceId: z.uuid(), ownerId: z.uuid() }),
});
export type InvoiceDrafted = TopicPayload<typeof invoiceDrafted>;

export const invoiceSent = defineTopic({
  name: "invoice.sent",
  payload: z.object({ invoiceId: z.uuid(), ownerId: z.uuid() }),
});
export type InvoiceSent = TopicPayload<typeof invoiceSent>;

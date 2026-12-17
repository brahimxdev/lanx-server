import { z } from "zod";
import { INVOICE_TRIGGERS } from "@/core/billing/index.js";
import { isoDate, minorAmount, uuid } from "@/core/http/index.js";

const nullableText = z.string().nullable();

const snapshotAddressSchema = z.strictObject({
  line1: nullableText,
  line2: nullableText,
  city: nullableText,
  region: nullableText,
  postalCode: nullableText,
  country: nullableText,
});

export const clientSnapshotSchema = z.strictObject({
  displayName: z.string(),
  companyName: nullableText,
  firstName: nullableText,
  lastName: nullableText,
  email: z.string(),
  phone: nullableText,
  address: snapshotAddressSchema,
  taxId: nullableText,
});
export type ClientSnapshot = z.infer<typeof clientSnapshotSchema>;

export const senderSnapshotSchema = z.strictObject({
  businessName: z.string(),
  legalName: nullableText,
  email: z.string(),
  taxId: nullableText,
  address: snapshotAddressSchema,
  logoUrl: nullableText,
  logoFileId: uuid.nullable(),
});
export type SenderSnapshot = z.infer<typeof senderSnapshotSchema>;

export const scheduleItemSchema = z.strictObject({
  position: z.number().int().min(0).max(49),
  title: z.string().min(1).max(200),
  description: z.string().max(1000).nullable(),
  amount: minorAmount.min(1),
  dueOn: isoDate.nullable(),
  invoiceTrigger: z.enum(INVOICE_TRIGGERS),
});
export type ScheduleItem = z.infer<typeof scheduleItemSchema>;

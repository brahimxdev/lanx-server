import { z } from "zod";
import { isoDate, minorAmount } from "@/core/http/index.js";
import { INVOICE_TRIGGERS } from "./billing.js";

// No .refine (keeps OpenAPI conversion): on_due_date without dueOn is checked in the service.
export const milestoneInput = z.strictObject({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(1000).nullable().optional(),
  amount: minorAmount.min(1),
  dueOn: isoDate.nullable().optional(),
  invoiceTrigger: z.enum(INVOICE_TRIGGERS).default("on_completion"),
});
export type MilestoneInput = z.infer<typeof milestoneInput>;

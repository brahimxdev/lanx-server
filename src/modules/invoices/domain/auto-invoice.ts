import type { InvoiceTrigger } from "@/core/billing/index.js";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import type { MilestoneRow, ProjectRow } from "@/modules/projects/projects.tables.js";

export interface AutoInvoiceCandidate {
  project: Pick<ProjectRow, "status">;
  milestone: Pick<
    MilestoneRow,
    "status" | "invoiceTrigger" | "invoiceId" | "autoInvoiceHandledAt" | "dueOn"
  >;
  trigger: InvoiceTrigger;
  today: string | null;
}

export const shouldAutoInvoice = ({
  project,
  milestone,
  trigger,
  today,
}: AutoInvoiceCandidate): boolean => {
  if (project.status === "archived") return false;
  if (milestone.invoiceId !== null || milestone.autoInvoiceHandledAt !== null) return false;
  if (milestone.invoiceTrigger !== trigger) return false;
  if (trigger === "on_completion") return milestone.status === "completed";
  return milestone.dueOn !== null && today !== null && milestone.dueOn <= today;
};

export const isPermanentDraftFailure = (err: unknown): err is AppException =>
  err instanceof AppException && err.code === PlatformErrors.VALIDATION_FAILED.code;

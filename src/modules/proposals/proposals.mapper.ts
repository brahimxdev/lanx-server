import { sumMinor } from "@/core/money/index.js";
import type { ProposalProblem } from "./domain/proposal-sendability.js";
import type { NewMilestone, ProposalDraftPatch } from "./proposals.repository.js";
import type {
  MilestoneInput,
  ProposalResponse,
  UpdateProposalRequest,
} from "./proposals.schemas.js";
import type { ProposalLineItemRow, ProposalMilestoneRow, ProposalRow } from "./proposals.tables.js";

export interface ProposalDetail {
  proposal: ProposalRow;
  lines: ProposalLineItemRow[];
  milestones: ProposalMilestoneRow[];
  problems: ProposalProblem[];
}

const iso = (date: Date | null): string | null => date?.toISOString() ?? null;

const blankToNull = <T>(value: T): T | null => (value === "" ? null : value);

export const toProposalResponse = ({
  proposal,
  lines,
  milestones,
  problems,
  publicUrl,
}: ProposalDetail & { publicUrl: string | null }): ProposalResponse => ({
  id: proposal.id,
  number: proposal.number,
  status: proposal.status,
  revision: proposal.revision,
  clientId: proposal.clientId,
  title: proposal.title,
  summary: proposal.summary,
  terms: proposal.terms,
  currency: proposal.currency,
  billingType: proposal.billingType,
  lineItems: lines.map((line) => ({
    id: line.id,
    description: line.description,
    quantity: Number(line.quantity),
    unitAmount: line.unitAmount,
    amount: line.amount,
  })),
  milestones: milestones.map((milestone) => ({
    id: milestone.id,
    title: milestone.title,
    description: milestone.description,
    amount: milestone.amount,
    dueOn: milestone.dueOn,
    invoiceTrigger: milestone.invoiceTrigger,
  })),
  subtotal: proposal.subtotal,
  discount: proposal.discount,
  taxRateBps: proposal.taxRateBps,
  tax: proposal.tax,
  total: proposal.total,
  scheduleTarget: proposal.subtotal - proposal.discount,
  scheduleTotal: sumMinor(milestones.map((milestone) => milestone.amount)),
  validUntilOn: proposal.validUntilOn,
  expiresAt: iso(proposal.expiresAt),
  problems,
  publicUrl,
  sentAt: iso(proposal.sentAt),
  viewedAt: iso(proposal.viewedAt),
  acceptedAt: iso(proposal.acceptedAt),
  acceptedByName: proposal.acceptedByName,
  declinedAt: iso(proposal.declinedAt),
  declineReason: proposal.declineReason,
  expiredAt: iso(proposal.expiredAt),
  createdAt: proposal.createdAt.toISOString(),
  updatedAt: proposal.updatedAt.toISOString(),
});

export const toMilestoneRows = (milestones: readonly MilestoneInput[]): NewMilestone[] =>
  milestones.map((milestone) => ({
    title: milestone.title,
    description: blankToNull(milestone.description ?? null),
    amount: milestone.amount,
    dueOn: milestone.dueOn ?? null,
    invoiceTrigger: milestone.invoiceTrigger,
  }));

export const toDraftPatch = (body: UpdateProposalRequest): ProposalDraftPatch => {
  const { lineItems: _lines, milestones: _milestones, ...fields } = body;
  return Object.fromEntries(
    Object.entries(fields)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, blankToNull(value)]),
  ) as ProposalDraftPatch;
};

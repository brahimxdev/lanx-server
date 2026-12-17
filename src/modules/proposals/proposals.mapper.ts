import type { ActivityEventRow } from "@/core/activity/index.js";
import type { BillingType, InvoiceTrigger, MilestoneInput } from "@/core/billing/index.js";
import type { Page } from "@/core/http/index.js";
import { sumMinor } from "@/core/money/index.js";
import type { CurrencyCode } from "@/core/reference/currencies.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import type { SenderProfile } from "@/modules/users/users.service.js";
import type { ProposalProblem } from "./domain/proposal-sendability.js";
import type { NewMilestone, ProposalDraftPatch } from "./proposals.repository.js";
import type {
  ActivityListResponse,
  ClientSnapshot,
  ListProposalsResponse,
  ProposalListItem,
  ProposalResponse,
  PublicProposalResponse,
  SenderSnapshot,
  UpdateProposalRequest,
} from "./proposals.schemas.js";
import type { ProposalLineItemRow, ProposalMilestoneRow, ProposalRow } from "./proposals.tables.js";

export interface ProposalDetail {
  proposal: ProposalRow;
  lines: ProposalLineItemRow[];
  milestones: ProposalMilestoneRow[];
  problems: ProposalProblem[];
  publicUrl: string | null;
}

export type ProposalListRow = ProposalRow & { clientName: string };

export interface AcceptedProposal {
  id: string;
  number: string;
  ownerId: string;
  clientId: string;
  title: string;
  summary: string | null;
  terms: string | null;
  currency: CurrencyCode;
  billingType: BillingType;
  lineItems: { description: string; quantity: string; unitAmount: number; amount: number }[];
  milestones: {
    position: number;
    title: string;
    description: string | null;
    amount: number;
    dueOn: string | null;
    invoiceTrigger: InvoiceTrigger;
  }[];
  subtotal: number;
  discount: number;
  taxRateBps: number;
  tax: number;
  total: number;
  agreedAmount: number;
  clientSnapshot: ClientSnapshot;
  senderSnapshot: SenderSnapshot;
  acceptedAt: Date;
  acceptedByName: string;
}

const iso = (date: Date | null): string | null => date?.toISOString() ?? null;

const blankToNull = <T>(value: T): T | null => (value === "" ? null : value);

export const toProposalResponse = ({
  proposal,
  lines,
  milestones,
  problems,
  publicUrl,
}: ProposalDetail): ProposalResponse => ({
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

export const toProposalListItem = (row: ProposalListRow): ProposalListItem => ({
  id: row.id,
  number: row.number,
  status: row.status,
  clientId: row.clientId,
  clientName: row.clientName,
  title: row.title,
  currency: row.currency,
  total: row.total,
  validUntilOn: row.validUntilOn,
  sentAt: iso(row.sentAt),
  acceptedAt: iso(row.acceptedAt),
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

export const toProposalListResponse = (page: Page<ProposalListRow>): ListProposalsResponse => ({
  data: page.data.map(toProposalListItem),
  nextCursor: page.nextCursor,
});

export const toActivityListResponse = (page: Page<ActivityEventRow>): ActivityListResponse => ({
  data: page.data.map((event) => ({
    id: event.id,
    action: event.action,
    actor: event.actor,
    occurredAt: event.occurredAt.toISOString(),
    data: event.data,
  })),
  nextCursor: page.nextCursor,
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

export const toClientSnapshot = (client: ClientRow): ClientSnapshot => ({
  displayName: client.displayName,
  companyName: client.companyName,
  firstName: client.firstName,
  lastName: client.lastName,
  email: client.email,
  phone: client.phone,
  address: {
    line1: client.addressLine1,
    line2: client.addressLine2,
    city: client.city,
    region: client.region,
    postalCode: client.postalCode,
    country: client.country,
  },
  taxId: client.taxId,
});

export const toSenderSnapshot = (profile: SenderProfile): SenderSnapshot => ({
  businessName: profile.businessName,
  legalName: profile.legalName,
  email: profile.email,
  taxId: profile.taxId,
  address: profile.address,
  logoUrl: profile.logoUrl,
});

const snapshotsOf = (proposal: ProposalRow) => {
  const { clientSnapshot, senderSnapshot } = proposal;
  if (!clientSnapshot || !senderSnapshot) {
    throw new Error(`Proposal ${proposal.id} has no snapshots`);
  }
  return { clientSnapshot, senderSnapshot };
};

export const toPublicProposal = (
  proposal: ProposalRow,
  lines: readonly ProposalLineItemRow[],
  milestones: readonly ProposalMilestoneRow[],
): PublicProposalResponse => {
  const { clientSnapshot, senderSnapshot } = snapshotsOf(proposal);
  return {
    number: proposal.number,
    status: proposal.status,
    title: proposal.title,
    summary: proposal.summary,
    terms: proposal.terms,
    currency: proposal.currency,
    billingType: proposal.billingType,
    lineItems: lines.map((line) => ({
      description: line.description,
      quantity: Number(line.quantity),
      unitAmount: line.unitAmount,
      amount: line.amount,
    })),
    milestones: milestones.map((milestone) => ({
      title: milestone.title,
      description: milestone.description,
      amount: milestone.amount,
      dueOn: milestone.dueOn,
    })),
    subtotal: proposal.subtotal,
    discount: proposal.discount,
    taxRateBps: proposal.taxRateBps,
    tax: proposal.tax,
    total: proposal.total,
    validUntilOn: proposal.validUntilOn,
    sentAt: iso(proposal.sentAt),
    acceptedAt: iso(proposal.acceptedAt),
    acceptedByName: proposal.acceptedByName,
    declinedAt: iso(proposal.declinedAt),
    from: {
      businessName: senderSnapshot.businessName,
      legalName: senderSnapshot.legalName,
      email: senderSnapshot.email,
      taxId: senderSnapshot.taxId,
      address: senderSnapshot.address,
      logoUrl: senderSnapshot.logoUrl,
    },
    to: {
      displayName: clientSnapshot.displayName,
      email: clientSnapshot.email,
      address: clientSnapshot.address,
      taxId: clientSnapshot.taxId,
    },
  };
};

export const toAcceptedProposal = (
  proposal: ProposalRow,
  lines: readonly ProposalLineItemRow[],
  milestones: readonly ProposalMilestoneRow[],
): AcceptedProposal => {
  const { acceptedAt, acceptedByName } = proposal;
  if (!acceptedAt || !acceptedByName) {
    throw new Error(`Proposal ${proposal.id} has no acceptance`);
  }
  return {
    id: proposal.id,
    number: proposal.number,
    ownerId: proposal.ownerId,
    clientId: proposal.clientId,
    title: proposal.title,
    summary: proposal.summary,
    terms: proposal.terms,
    // Validated as a CurrencyCode by the write schemas.
    currency: proposal.currency as CurrencyCode,
    billingType: proposal.billingType,
    lineItems: lines.map((line) => ({
      description: line.description,
      quantity: line.quantity,
      unitAmount: line.unitAmount,
      amount: line.amount,
    })),
    milestones: milestones.map((milestone) => ({
      position: milestone.position,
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
    agreedAmount: proposal.subtotal - proposal.discount,
    ...snapshotsOf(proposal),
    acceptedAt,
    acceptedByName,
  };
};

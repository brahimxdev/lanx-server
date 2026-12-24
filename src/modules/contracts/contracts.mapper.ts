import type { ActivityEventRow } from "@/core/activity/index.js";
import type { BillingType, InvoiceTrigger, MilestoneInput } from "@/core/billing/index.js";
import type { Page } from "@/core/http/index.js";
import { sumMinor } from "@/core/money/index.js";
import type { CurrencyCode } from "@/core/reference/index.js";
import type { AcceptedProposal } from "@/modules/proposals/proposals.mapper.js";
import type { SignedDownload } from "@/modules/files/files.service.js";
import type { DownloadUrlResponse } from "@/modules/files/files.schemas.js";
import type { SenderProfile } from "@/modules/users/users.service.js";
import type { ContractDraftPatch, NewContract } from "./contracts.repository.js";
import type {
  ActivityListResponse,
  ContractListItem,
  ContractResponse,
  ListContractsResponse,
  PublicContractResponse,
  ScheduleInput,
  ScheduleItem,
  SenderSnapshot,
  UpdateContractRequest,
} from "./contracts.schemas.js";
import type { ContractRow, ContractSignatureRow } from "./contracts.tables.js";
import { CONSENT_TEXT, CONSENT_VERSION } from "./domain/consent.js";
import { problemsOf } from "./domain/contract-sendability.js";
import { scopeFromProposal } from "./domain/scope-from-proposal.js";
import { SIGNER_PARTIES } from "./domain/signature.js";

export interface ContractDetail {
  contract: ContractRow;
  signatures: ContractSignatureRow[];
  publicUrl: string | null;
}

export interface SignedContract {
  id: string;
  number: string;
  ownerId: string;
  clientId: string;
  proposalId: string | null;
  title: string;
  currency: CurrencyCode;
  taxRateBps: number;
  billingType: BillingType;
  totalAmount: number;
  milestones: {
    position: number;
    title: string;
    description: string | null;
    amount: number;
    dueOn: string | null;
    invoiceTrigger: InvoiceTrigger;
  }[];
  revision: number;
  signedAt: Date;
}

const iso = (date: Date | null): string | null => date?.toISOString() ?? null;

const byParty = (signatures: readonly ContractSignatureRow[]): ContractSignatureRow[] =>
  [...signatures].sort((a, b) => SIGNER_PARTIES.indexOf(a.party) - SIGNER_PARTIES.indexOf(b.party));

const blankToNull = (value: string | null | undefined): string | null =>
  value === undefined || value === "" ? null : value;

export const toContractResponse = ({
  contract,
  signatures,
  publicUrl,
}: ContractDetail): ContractResponse => {
  const milestones = contract.milestoneSchedule;
  return {
    id: contract.id,
    number: contract.number,
    status: contract.status,
    revision: contract.revision,
    proposalId: contract.proposalId,
    clientId: contract.clientId,
    title: contract.title,
    scope: contract.scope,
    terms: contract.terms,
    currency: contract.currency,
    taxRateBps: contract.taxRateBps,
    schedule: {
      billingType: contract.billingType,
      totalAmount: contract.totalAmount,
      milestones,
    },
    scheduleTotal: sumMinor(milestones.map((milestone) => milestone.amount)),
    problems:
      contract.status === "draft"
        ? problemsOf({
            scope: contract.scope,
            billingType: contract.billingType,
            totalAmount: contract.totalAmount,
            milestones,
          })
        : [],
    contentHash: contract.contentHash,
    publicUrl,
    signatures: byParty(signatures).map((signature) => ({
      party: signature.party,
      name: signature.signerName,
      email: signature.signerEmail,
      signedAt: signature.signedAt.toISOString(),
    })),
    sentAt: iso(contract.sentAt),
    viewedAt: iso(contract.viewedAt),
    signedAt: iso(contract.signedAt),
    voidedAt: iso(contract.voidedAt),
    voidReason: contract.voidReason,
    signedPdfFileId: contract.signedPdfFileId,
    createdAt: contract.createdAt.toISOString(),
    updatedAt: contract.updatedAt.toISOString(),
  };
};

export const toPublicContract = (
  contract: ContractRow,
  signatures: readonly ContractSignatureRow[],
): PublicContractResponse => {
  const { clientSnapshot, senderSnapshot, contentHash } = contract;
  if (!clientSnapshot || !senderSnapshot || !contentHash) {
    throw new Error(`Contract ${contract.id} has no sent content`);
  }
  return {
    number: contract.number,
    status: contract.status,
    revision: contract.revision,
    title: contract.title,
    scope: contract.scope,
    terms: contract.terms,
    currency: contract.currency,
    taxRateBps: contract.taxRateBps,
    schedule: {
      billingType: contract.billingType,
      totalAmount: contract.totalAmount,
      milestones: contract.milestoneSchedule.map(({ title, description, amount, dueOn }) => ({
        title,
        description,
        amount,
        dueOn,
      })),
    },
    contentHash,
    consent: { version: CONSENT_VERSION, text: CONSENT_TEXT },
    signatures: byParty(signatures).map((signature) => ({
      party: signature.party,
      name: signature.signerName,
      signedAt: signature.signedAt.toISOString(),
    })),
    sentAt: iso(contract.sentAt),
    signedAt: iso(contract.signedAt),
    pdfReady: contract.signedPdfFileId !== null,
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

export const toContractSenderSnapshot = (profile: SenderProfile): SenderSnapshot => ({
  businessName: profile.businessName,
  legalName: profile.legalName,
  email: profile.email,
  taxId: profile.taxId,
  address: profile.address,
  logoUrl: profile.logoUrl,
  logoFileId: profile.logoFileId,
});

export type ContractListRow = ContractRow & { clientName: string };

export const toContractListItem = (row: ContractListRow): ContractListItem => ({
  id: row.id,
  number: row.number,
  status: row.status,
  clientId: row.clientId,
  clientName: row.clientName,
  proposalId: row.proposalId,
  title: row.title,
  currency: row.currency,
  totalAmount: row.totalAmount,
  sentAt: iso(row.sentAt),
  signedAt: iso(row.signedAt),
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

export const toContractListResponse = (page: Page<ContractListRow>): ListContractsResponse => ({
  data: page.data.map(toContractListItem),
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

export const toScheduleItems = (milestones: readonly MilestoneInput[]): ScheduleItem[] =>
  milestones.map((milestone, position) => ({
    position,
    title: milestone.title,
    description: blankToNull(milestone.description),
    amount: milestone.amount,
    dueOn: milestone.dueOn ?? null,
    invoiceTrigger: milestone.invoiceTrigger,
  }));

export const toScheduleColumns = (schedule: ScheduleInput) => ({
  billingType: schedule.billingType,
  totalAmount: schedule.totalAmount,
  milestoneSchedule: toScheduleItems(schedule.milestones),
});

export const fromAccepted = (proposal: AcceptedProposal, number: string): NewContract => ({
  ownerId: proposal.ownerId,
  number,
  proposalId: proposal.id,
  clientId: proposal.clientId,
  title: proposal.title,
  scope: scopeFromProposal(proposal),
  terms: proposal.terms,
  currency: proposal.currency,
  billingType: proposal.billingType,
  totalAmount: proposal.agreedAmount,
  taxRateBps: proposal.taxRateBps,
  milestoneSchedule: proposal.milestones.map(
    ({ position, title, description, amount, dueOn, invoiceTrigger }) => ({
      position,
      title,
      description,
      amount,
      dueOn,
      invoiceTrigger,
    }),
  ),
});

export const toSignedContract = (contract: ContractRow): SignedContract => {
  const { signedAt } = contract;
  if (!signedAt) throw new Error(`Contract ${contract.id} has no signature date`);
  return {
    id: contract.id,
    number: contract.number,
    ownerId: contract.ownerId,
    clientId: contract.clientId,
    proposalId: contract.proposalId,
    title: contract.title,
    // Validated as a CurrencyCode by the write schemas.
    currency: contract.currency as CurrencyCode,
    taxRateBps: contract.taxRateBps,
    billingType: contract.billingType,
    totalAmount: contract.totalAmount,
    milestones: contract.milestoneSchedule
      .map(({ position, title, description, amount, dueOn, invoiceTrigger }) => ({
        position,
        title,
        description,
        amount,
        dueOn,
        invoiceTrigger,
      }))
      .sort((a, b) => a.position - b.position),
    revision: contract.revision,
    signedAt,
  };
};

export const toContractDraftPatch = (body: UpdateContractRequest): ContractDraftPatch => ({
  ...(body.clientId !== undefined && { clientId: body.clientId }),
  ...(body.title !== undefined && { title: body.title }),
  ...(body.scope !== undefined && { scope: blankToNull(body.scope) }),
  ...(body.terms !== undefined && { terms: blankToNull(body.terms) }),
  ...(body.currency !== undefined && { currency: body.currency }),
  ...(body.taxRateBps !== undefined && { taxRateBps: body.taxRateBps }),
  ...(body.schedule !== undefined && toScheduleColumns(body.schedule)),
});

export const toDownloadUrlResponse = ({ url, expiresAt }: SignedDownload): DownloadUrlResponse => ({
  url,
  expiresAt: expiresAt.toISOString(),
});

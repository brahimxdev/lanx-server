import type { DbExecutor } from "@/core/database/database.types.js";
import type { NewContract } from "@/modules/contracts/contracts.repository.js";
import type {
  ClientSnapshot,
  ScheduleItem,
  SenderSnapshot,
} from "@/modules/contracts/contracts.schemas.js";
import {
  type ContractRow,
  type ContractSignatureRow,
  type NewContractRow,
  contractSignatures,
  contracts,
} from "@/modules/contracts/contracts.tables.js";
import { CONSENT_VERSION } from "@/modules/contracts/domain/consent.js";
import { contentHashOf } from "@/modules/contracts/domain/content-hash.js";
import { buildClientSnapshot, buildSenderSnapshot, testPublicLinks } from "./proposals.js";

let sequence = 0;

export const buildScheduleItems = (): ScheduleItem[] => [
  {
    position: 0,
    title: "Deposit",
    description: null,
    amount: 90000,
    dueOn: "2027-04-01",
    invoiceTrigger: "on_due_date",
  },
  {
    position: 1,
    title: "Delivery",
    description: "Final files",
    amount: 100000,
    dueOn: null,
    invoiceTrigger: "on_completion",
  },
];

export const buildContractClientSnapshot = (
  overrides: Partial<ClientSnapshot> = {},
): ClientSnapshot => buildClientSnapshot(overrides);

export const buildContractSenderSnapshot = (
  overrides: Partial<SenderSnapshot> = {},
): SenderSnapshot => ({ ...buildSenderSnapshot(), logoFileId: null, ...overrides });

export const buildContract = (
  ownerId: string,
  clientId: string,
  overrides: Partial<NewContract> = {},
): NewContract => ({
  number: `CON-${String(++sequence).padStart(4, "0")}`,
  proposalId: null,
  title: "Brand refresh agreement",
  scope: "A new logo, palette and type system.",
  terms: "50% upfront.",
  currency: "USD",
  billingType: "milestone",
  totalAmount: 190000,
  taxRateBps: 750,
  milestoneSchedule: buildScheduleItems(),
  ...overrides,
  ownerId,
  clientId,
});

export const insertContract = async (
  db: DbExecutor,
  ownerId: string,
  clientId: string,
  overrides: Partial<NewContractRow> = {},
): Promise<ContractRow> => {
  const [row] = await db
    .insert(contracts)
    .values({ ...buildContract(ownerId, clientId), ...overrides, ownerId, clientId })
    .returning();
  if (!row) throw new Error("insertContract returned no row");
  return row;
};

export interface InsertedSentContract {
  contract: ContractRow;
  signature: ContractSignatureRow;
  token: string;
}

export const insertSentContract = async (
  db: DbExecutor,
  ownerId: string,
  clientId: string,
  overrides: Partial<NewContractRow> = {},
): Promise<InsertedSentContract> => {
  const link = testPublicLinks.issue();
  const base = buildContract(ownerId, clientId);
  const client = buildContractClientSnapshot();
  const sender = buildContractSenderSnapshot();
  const contentHash = contentHashOf({
    number: base.number,
    revision: 1,
    title: base.title,
    scope: base.scope ?? null,
    terms: base.terms ?? null,
    currency: base.currency,
    billingType: base.billingType ?? "fixed",
    totalAmount: base.totalAmount ?? 0,
    taxRateBps: base.taxRateBps ?? 0,
    milestones: base.milestoneSchedule ?? [],
    client,
    sender,
    consentVersion: CONSENT_VERSION,
  });
  const sentAt = new Date();
  const contract = await insertContract(db, ownerId, clientId, {
    ...base,
    status: "sent",
    revision: 1,
    sentAt,
    clientSnapshot: client,
    senderSnapshot: sender,
    contentHash,
    publicTokenHash: link.hash,
    publicTokenCiphertext: link.ciphertext,
    ...overrides,
  });
  const [signature] = await db
    .insert(contractSignatures)
    .values({
      ownerId,
      contractId: contract.id,
      revision: contract.revision,
      party: "owner",
      signerName: "Sam Owner",
      signerEmail: sender.email,
      signedAt: sentAt,
      ip: "203.0.113.7",
      userAgent: "Mozilla/5.0",
      consentVersion: CONSENT_VERSION,
      contentHash: contract.contentHash ?? contentHash,
    })
    .returning();
  if (!signature) throw new Error("insertSentContract signature returned no row");
  return { contract, signature, token: link.token };
};

export interface InsertedSignedContract extends InsertedSentContract {
  clientSignature: ContractSignatureRow;
}

export const insertSignedContract = async (
  db: DbExecutor,
  ownerId: string,
  clientId: string,
  { signedAt = new Date(), ...overrides }: Partial<NewContractRow> & { signedAt?: Date } = {},
): Promise<InsertedSignedContract> => {
  const sent = await insertSentContract(db, ownerId, clientId, {
    status: "signed",
    signedAt,
    ...overrides,
  });
  const { contract } = sent;
  const [clientSignature] = await db
    .insert(contractSignatures)
    .values({
      ownerId,
      contractId: contract.id,
      revision: contract.revision,
      party: "client",
      signerName: "Chidi Client",
      signerEmail: contract.clientSnapshot?.email ?? "client@example.com",
      signedAt,
      ip: "198.51.100.4",
      userAgent: "Mozilla/5.0 Client",
      consentVersion: CONSENT_VERSION,
      contentHash: contract.contentHash ?? "",
    })
    .returning();
  if (!clientSignature) throw new Error("insertSignedContract signature returned no row");
  return { ...sent, clientSignature };
};

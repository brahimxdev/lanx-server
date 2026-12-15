import { PublicLinksService } from "@/core/public-links/index.js";
import type { DbExecutor } from "@/core/database/database.types.js";
import type {
  NewLineItem,
  NewMilestone,
  NewProposal,
} from "@/modules/proposals/proposals.repository.js";
import type { ClientSnapshot, SenderSnapshot } from "@/modules/proposals/proposals.schemas.js";
import {
  type NewProposalRow,
  type ProposalLineItemRow,
  type ProposalMilestoneRow,
  type ProposalRow,
  proposalLineItems,
  proposalMilestones,
  proposals,
} from "@/modules/proposals/proposals.tables.js";
import { TEST_PUBLIC_LINKS_CONFIG } from "../fakes/public-links-config.js";

let sequence = 0;

export const testPublicLinks = new PublicLinksService(TEST_PUBLIC_LINKS_CONFIG);

export const buildProposal = (
  ownerId: string,
  clientId: string,
  overrides: Partial<NewProposal> = {},
): NewProposal => ({
  number: `PRO-${String(++sequence).padStart(4, "0")}`,
  title: "Brand refresh",
  summary: "A new logo, palette and type system.",
  terms: "50% upfront.",
  currency: "USD",
  billingType: "fixed",
  discount: 10000,
  taxRateBps: 750,
  subtotal: 200000,
  tax: 14250,
  total: 204250,
  validUntilOn: null,
  ...overrides,
  ownerId,
  clientId,
});

export const buildLineItems = (): NewLineItem[] => [
  { description: "Discovery workshop", quantity: "1.000", unitAmount: 150000, amount: 150000 },
  { description: "Logo concepts", quantity: "2.000", unitAmount: 25000, amount: 50000 },
];

export const buildMilestones = (): NewMilestone[] => [
  { title: "Full payment", description: null, amount: 190000, dueOn: null },
];

export const buildClientSnapshot = (overrides: Partial<ClientSnapshot> = {}): ClientSnapshot => ({
  displayName: "Acme Ltd",
  companyName: "Acme Ltd",
  firstName: "Ada",
  lastName: "Obi",
  email: "ada@acme.example",
  phone: null,
  address: {
    line1: "12 Marina Road",
    line2: null,
    city: "Lagos",
    region: "Lagos",
    postalCode: "101001",
    country: "NG",
  },
  taxId: null,
  ...overrides,
});

export const buildSenderSnapshot = (overrides: Partial<SenderSnapshot> = {}): SenderSnapshot => ({
  businessName: "Studio Nine",
  legalName: null,
  email: "owner@studio.example",
  taxId: null,
  address: { line1: null, line2: null, city: null, region: null, postalCode: null, country: "NG" },
  logoUrl: null,
  ...overrides,
});

export interface InsertedProposal {
  proposal: ProposalRow;
  lines: ProposalLineItemRow[];
  milestones: ProposalMilestoneRow[];
}

export interface InsertProposalOptions {
  lines?: NewLineItem[];
  milestones?: NewMilestone[];
}

export const insertProposal = async (
  db: DbExecutor,
  ownerId: string,
  clientId: string,
  overrides: Partial<NewProposalRow> = {},
  options: InsertProposalOptions = {},
): Promise<InsertedProposal> => {
  const [proposal] = await db
    .insert(proposals)
    .values({ ...buildProposal(ownerId, clientId), ...overrides, ownerId, clientId })
    .returning();
  if (!proposal) throw new Error("insertProposal returned no row");

  const lineInputs = options.lines ?? buildLineItems();
  const milestoneInputs = options.milestones ?? buildMilestones();
  const lines =
    lineInputs.length === 0
      ? []
      : await db
          .insert(proposalLineItems)
          .values(
            lineInputs.map((line, position) => ({
              ...line,
              ownerId,
              proposalId: proposal.id,
              position,
            })),
          )
          .returning();
  const milestones =
    milestoneInputs.length === 0
      ? []
      : await db
          .insert(proposalMilestones)
          .values(
            milestoneInputs.map((milestone, position) => ({
              ...milestone,
              ownerId,
              proposalId: proposal.id,
              position,
            })),
          )
          .returning();
  return { proposal, lines, milestones };
};

export const insertSentProposal = async (
  db: DbExecutor,
  ownerId: string,
  clientId: string,
  overrides: Partial<NewProposalRow> = {},
  options: InsertProposalOptions = {},
): Promise<InsertedProposal & { token: string }> => {
  const link = testPublicLinks.issue();
  const inserted = await insertProposal(
    db,
    ownerId,
    clientId,
    {
      status: "sent",
      revision: 1,
      sentAt: new Date(),
      clientSnapshot: buildClientSnapshot(),
      senderSnapshot: buildSenderSnapshot(),
      publicTokenHash: link.hash,
      publicTokenCiphertext: link.ciphertext,
      ...overrides,
    },
    options,
  );
  return { ...inserted, token: link.token };
};

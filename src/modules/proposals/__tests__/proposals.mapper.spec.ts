import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { toDraftPatch, toMilestoneRows, toProposalResponse } from "../proposals.mapper.js";
import type {
  ProposalLineItemRow,
  ProposalMilestoneRow,
  ProposalRow,
} from "../proposals.tables.js";

const createdAt = new Date("2026-12-14T09:00:00.000Z");
const updatedAt = new Date("2026-12-14T10:00:00.000Z");
const ownerId = randomUUID();
const proposalId = randomUUID();

const proposalRow = (overrides: Partial<ProposalRow> = {}): ProposalRow => ({
  id: proposalId,
  ownerId,
  clientId: randomUUID(),
  number: "PRO-0007",
  status: "draft",
  title: "Brand refresh",
  summary: null,
  terms: null,
  currency: "USD",
  billingType: "milestone",
  discount: 10000,
  taxRateBps: 750,
  subtotal: 200000,
  tax: 14250,
  total: 204250,
  validUntilOn: "2027-01-31",
  expiresAt: null,
  revision: 0,
  clientSnapshot: null,
  senderSnapshot: null,
  publicTokenHash: null,
  publicTokenCiphertext: null,
  publicTokenRevokedAt: null,
  sentAt: null,
  viewedAt: null,
  acceptedAt: null,
  acceptedByName: null,
  acceptedIp: null,
  acceptedUserAgent: null,
  declinedAt: null,
  declineReason: null,
  expiredAt: null,
  createdAt,
  updatedAt,
  ...overrides,
});

const lineRow = (position: number, quantity: string, unitAmount: number, amount: number) =>
  ({
    id: randomUUID(),
    ownerId,
    proposalId,
    position,
    description: `Line ${position}`,
    quantity,
    unitAmount,
    amount,
    createdAt,
    updatedAt,
  }) satisfies ProposalLineItemRow;

const milestoneRow = (position: number, amount: number) =>
  ({
    id: randomUUID(),
    ownerId,
    proposalId,
    position,
    title: `Milestone ${position}`,
    description: null,
    amount,
    dueOn: position === 0 ? "2027-01-05" : null,
    invoiceTrigger: position === 0 ? "on_due_date" : "on_completion",
    createdAt,
    updatedAt,
  }) satisfies ProposalMilestoneRow;

describe("toProposalResponse", () => {
  const lines = [lineRow(0, "1.000", 150000, 150000), lineRow(1, "12.500", 4000, 50000)];
  const milestones = [milestoneRow(0, 50000), milestoneRow(1, 140000)];

  it("returns exactly the owner resource keys, leaving out evidence, snapshots and token data", () => {
    const response = toProposalResponse({
      proposal: proposalRow(),
      lines,
      milestones,
      problems: [],
      publicUrl: null,
    });

    expect(Object.keys(response).sort()).toEqual(
      [
        "id",
        "number",
        "status",
        "revision",
        "clientId",
        "title",
        "summary",
        "terms",
        "currency",
        "billingType",
        "lineItems",
        "milestones",
        "subtotal",
        "discount",
        "taxRateBps",
        "tax",
        "total",
        "scheduleTarget",
        "scheduleTotal",
        "validUntilOn",
        "expiresAt",
        "problems",
        "publicUrl",
        "sentAt",
        "viewedAt",
        "acceptedAt",
        "acceptedByName",
        "declinedAt",
        "declineReason",
        "expiredAt",
        "createdAt",
        "updatedAt",
      ].sort(),
    );
    expect(Object.keys(response.lineItems[0] ?? {}).sort()).toEqual(
      ["id", "description", "quantity", "unitAmount", "amount"].sort(),
    );
    expect(Object.keys(response.milestones[0] ?? {}).sort()).toEqual(
      ["id", "title", "description", "amount", "dueOn", "invoiceTrigger"].sort(),
    );
  });

  it("maps quantity strings to numbers and derives the schedule target and total", () => {
    const response = toProposalResponse({
      proposal: proposalRow(),
      lines,
      milestones,
      problems: [],
      publicUrl: null,
    });

    expect(response.lineItems.map((line) => line.quantity)).toEqual([1, 12.5]);
    expect(response).toMatchObject({ scheduleTarget: 190000, scheduleTotal: 190000 });
    expect(response.milestones[0]).toMatchObject({
      dueOn: "2027-01-05",
      invoiceTrigger: "on_due_date",
    });
  });

  it("writes dates as ISO strings and passes problems and publicUrl through", () => {
    const sentAt = new Date("2026-12-15T08:00:00.000Z");
    const response = toProposalResponse({
      proposal: proposalRow({ status: "sent", revision: 1, sentAt, acceptedIp: "203.0.113.7" }),
      lines: [],
      milestones: [],
      problems: ["no_line_items", "no_milestones"],
      publicUrl: "https://app.example/p/proposals/token",
    });

    expect(response).toMatchObject({
      sentAt: "2026-12-15T08:00:00.000Z",
      createdAt: "2026-12-14T09:00:00.000Z",
      updatedAt: "2026-12-14T10:00:00.000Z",
      expiresAt: null,
      problems: ["no_line_items", "no_milestones"],
      publicUrl: "https://app.example/p/proposals/token",
      scheduleTotal: 0,
    });
    expect(JSON.stringify(response)).not.toContain("203.0.113.7");
  });
});

describe("toDraftPatch", () => {
  it("stores empty optional text as null and leaves missing keys out", () => {
    expect(toDraftPatch({ summary: "", terms: null, title: "New" })).toEqual({
      summary: null,
      terms: null,
      title: "New",
    });
  });

  it("never carries the line or milestone arrays", () => {
    expect(
      toDraftPatch({ discount: 0, lineItems: [], milestones: [], validUntilOn: null }),
    ).toEqual({ discount: 0, validUntilOn: null });
  });
});

describe("toMilestoneRows", () => {
  it("maps an empty or missing description and dueOn to null", () => {
    expect(
      toMilestoneRows([
        { title: "Deposit", description: "", amount: 100, invoiceTrigger: "on_completion" },
      ]),
    ).toEqual([
      {
        title: "Deposit",
        description: null,
        amount: 100,
        dueOn: null,
        invoiceTrigger: "on_completion",
      },
    ]);
  });
});

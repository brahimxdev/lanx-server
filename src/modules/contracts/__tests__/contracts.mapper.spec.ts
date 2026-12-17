import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { toContractDraftPatch, toContractResponse, toScheduleItems } from "../contracts.mapper.js";
import type { ContractRow, ContractSignatureRow } from "../contracts.tables.js";

const createdAt = new Date("2026-12-14T09:00:00.000Z");
const updatedAt = new Date("2026-12-14T10:00:00.000Z");
const sentAt = new Date("2026-12-15T09:00:00.000Z");
const ownerId = randomUUID();
const contractId = randomUUID();
const HASH = "a".repeat(64);

const contractRow = (overrides: Partial<ContractRow> = {}): ContractRow => ({
  id: contractId,
  ownerId,
  clientId: randomUUID(),
  proposalId: null,
  number: "CON-0007",
  status: "draft",
  revision: 0,
  title: "Brand refresh agreement",
  scope: null,
  terms: null,
  currency: "USD",
  billingType: "fixed",
  totalAmount: 0,
  taxRateBps: 0,
  milestoneSchedule: [],
  clientSnapshot: null,
  senderSnapshot: null,
  contentHash: null,
  publicTokenHash: null,
  publicTokenCiphertext: null,
  publicTokenRevokedAt: null,
  sentAt: null,
  viewedAt: null,
  signedAt: null,
  voidedAt: null,
  voidReason: null,
  signedPdfFileId: null,
  createdAt,
  updatedAt,
  ...overrides,
});

const signatureRow = (
  party: ContractSignatureRow["party"],
  overrides: Partial<ContractSignatureRow> = {},
): ContractSignatureRow => ({
  id: randomUUID(),
  ownerId,
  contractId,
  revision: 1,
  party,
  signerName: party === "owner" ? "Ada Obi" : "Chidi Client",
  signerEmail: party === "owner" ? "ada@studio.test" : "chidi@client.test",
  signedAt: sentAt,
  ip: "203.0.113.7",
  userAgent: "Mozilla/5.0",
  consentVersion: "2026-12-v1",
  contentHash: HASH,
  createdAt: sentAt,
  updatedAt: sentAt,
  ...overrides,
});

const schedule = [
  {
    position: 0,
    title: "Deposit",
    description: null,
    amount: 50000,
    dueOn: "2027-01-05",
    invoiceTrigger: "on_due_date" as const,
  },
  {
    position: 1,
    title: "Delivery",
    description: null,
    amount: 140000,
    dueOn: null,
    invoiceTrigger: "on_completion" as const,
  },
];

const sentRow = () =>
  contractRow({
    status: "sent",
    revision: 1,
    scope: null,
    billingType: "milestone",
    totalAmount: 190000,
    milestoneSchedule: schedule,
    contentHash: HASH,
    sentAt,
  });

describe("toContractResponse", () => {
  it("maps a fresh draft with ISO dates, the default schedule and its problems", () => {
    const res = toContractResponse(
      { contract: contractRow(), signatures: [] },
      { publicUrl: null },
    );

    expect(res).toMatchObject({
      id: contractId,
      number: "CON-0007",
      status: "draft",
      schedule: { billingType: "fixed", totalAmount: 0, milestones: [] },
      scheduleTotal: 0,
      problems: ["no_scope", "zero_total", "no_milestones", "fixed_needs_one_milestone"],
      signatures: [],
      publicUrl: null,
      sentAt: null,
      createdAt: "2026-12-14T09:00:00.000Z",
      updatedAt: "2026-12-14T10:00:00.000Z",
    });
  });

  it("returns the schedule from the jsonb and sums it", () => {
    const res = toContractResponse(
      {
        contract: contractRow({
          scope: "Logo",
          billingType: "milestone",
          totalAmount: 190000,
          milestoneSchedule: schedule,
        }),
        signatures: [],
      },
      { publicUrl: null },
    );

    expect(res.schedule.milestones).toEqual(schedule);
    expect(res.scheduleTotal).toBe(190000);
    expect(res.problems).toEqual([]);
  });

  it("computes problems for drafts only", () => {
    const res = toContractResponse({ contract: sentRow(), signatures: [] }, { publicUrl: null });

    expect(res.problems).toEqual([]);
  });

  it("returns signatures in owner, client order without IP, user agent or consent version", () => {
    const res = toContractResponse(
      { contract: sentRow(), signatures: [signatureRow("client"), signatureRow("owner")] },
      { publicUrl: "https://app.lanx.test/p/contracts/x" },
    );

    expect(res.signatures).toEqual([
      {
        party: "owner",
        name: "Ada Obi",
        email: "ada@studio.test",
        signedAt: "2026-12-15T09:00:00.000Z",
      },
      {
        party: "client",
        name: "Chidi Client",
        email: "chidi@client.test",
        signedAt: "2026-12-15T09:00:00.000Z",
      },
    ]);
    for (const signature of res.signatures) {
      expect(Object.keys(signature).sort()).toEqual(["email", "name", "party", "signedAt"]);
    }
    expect(JSON.stringify(res)).not.toMatch(/203\.0\.113\.7|Mozilla|2026-12-v1/);
    expect(res.publicUrl).toBe("https://app.lanx.test/p/contracts/x");
  });

  it("never returns token, snapshot or owner columns", () => {
    const res = toContractResponse({ contract: sentRow(), signatures: [] }, { publicUrl: null });

    for (const key of [
      "ownerId",
      "publicTokenHash",
      "publicTokenCiphertext",
      "publicTokenRevokedAt",
      "clientSnapshot",
      "senderSnapshot",
      "milestoneSchedule",
    ]) {
      expect(res).not.toHaveProperty(key);
    }
  });
});

describe("toScheduleItems", () => {
  it("numbers positions by array order and stores blanks as null", () => {
    expect(
      toScheduleItems([
        { title: "A", description: "", amount: 1, invoiceTrigger: "on_completion" },
        { title: "B", amount: 2, dueOn: "2027-01-05", invoiceTrigger: "on_due_date" },
      ]),
    ).toEqual([
      {
        position: 0,
        title: "A",
        description: null,
        amount: 1,
        dueOn: null,
        invoiceTrigger: "on_completion",
      },
      {
        position: 1,
        title: "B",
        description: null,
        amount: 2,
        dueOn: "2027-01-05",
        invoiceTrigger: "on_due_date",
      },
    ]);
  });
});

describe("toContractDraftPatch", () => {
  it("keeps only the given fields and stores empty text as null", () => {
    expect(toContractDraftPatch({ title: "New", scope: "", terms: null })).toEqual({
      title: "New",
      scope: null,
      terms: null,
    });
  });

  it("replaces the whole schedule", () => {
    expect(
      toContractDraftPatch({
        schedule: {
          billingType: "fixed",
          totalAmount: 100,
          milestones: [{ title: "All", amount: 100, invoiceTrigger: "on_completion" }],
        },
      }),
    ).toEqual({
      billingType: "fixed",
      totalAmount: 100,
      milestoneSchedule: [
        {
          position: 0,
          title: "All",
          description: null,
          amount: 100,
          dueOn: null,
          invoiceTrigger: "on_completion",
        },
      ],
    });
  });
});

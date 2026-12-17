import { createHash } from "node:crypto";
import type { BillingType } from "@/core/billing/index.js";
import type { ClientSnapshot, ScheduleItem, SenderSnapshot } from "../contracts.schemas.js";

export interface ContractContent {
  number: string;
  revision: number;
  title: string;
  scope: string | null;
  terms: string | null;
  currency: string;
  billingType: BillingType;
  totalAmount: number;
  taxRateBps: number;
  milestones: ScheduleItem[];
  client: ClientSnapshot;
  sender: Omit<SenderSnapshot, "logoFileId" | "logoUrl">;
  consentVersion: string;
}

export const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value))
    return `[${value.map((item) => canonicalJson(item ?? null)).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
};

export const contentHashOf = (content: ContractContent): string => {
  // Picked field by field: a full SenderSnapshot passed in must not leak its logo fields into the hash.
  const { businessName, legalName, email, taxId, address } = content.sender;
  const hashed = { ...content, sender: { businessName, legalName, email, taxId, address } };
  return createHash("sha256").update(canonicalJson(hashed)).digest("hex");
};

import { createHmac, randomUUID } from "node:crypto";

export const TEST_WEBHOOK_SECRET = "whsec_test";

export interface BachsEvent {
  id: string;
  type: string;
  created_at: string;
  organization_id: string;
  account?: string | undefined;
  data: Record<string, unknown>;
  [field: string]: unknown;
}

export const buildBachsEvent = (overrides: Partial<BachsEvent> = {}): BachsEvent => ({
  id: `evt_${randomUUID()}`,
  type: "collection.succeeded",
  created_at: "2026-06-15T12:00:00Z",
  organization_id: "org_platform",
  account: "acct_1",
  data: { charge_id: "ch_1", amount_paid: "125.00" },
  ...overrides,
});

export const nowSeconds = (): number => Math.floor(Date.now() / 1000);

export const bachsSignature = (
  body: string,
  { secret = TEST_WEBHOOK_SECRET, timestamp = nowSeconds() } = {},
): string => createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");

export const signedHeaders = (
  body: string,
  { secret = TEST_WEBHOOK_SECRET, timestamp = nowSeconds() } = {},
): Record<string, string> => ({
  "content-type": "application/json",
  "x-bachs-signature-v2": `t=${timestamp},v1=${bachsSignature(body, { secret, timestamp })}`,
});

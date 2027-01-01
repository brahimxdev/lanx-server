import { canCollect, type Capabilities } from "./payment-methods.js";

export const ACCOUNT_STATUSES = [
  "not_connected",
  "active",
  "action_required",
  "onboarding",
] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

export interface AccountState {
  readonly providerAccountId: string | null;
  readonly capabilities: Capabilities;
  readonly requirementsDue: boolean;
  readonly collectionReadyAt: Date | null;
}

export const accountStatus = (account: AccountState | null): AccountStatus => {
  if (!account?.providerAccountId) return "not_connected";
  if (canCollect(account.capabilities) && !account.requirementsDue) return "active";
  return account.collectionReadyAt ? "action_required" : "onboarding";
};

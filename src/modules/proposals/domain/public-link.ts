import type { ProposalStatus } from "./proposal-status.js";

export interface PublicLinkState {
  status: ProposalStatus;
  publicTokenRevokedAt: Date | null;
  expiresAt: Date | null;
}

export const isPublicLinkActive = (
  { status, publicTokenRevokedAt, expiresAt }: PublicLinkState,
  now: Date,
): boolean => {
  if (publicTokenRevokedAt !== null || status === "draft" || status === "expired") return false;
  if (status === "sent" && expiresAt !== null && expiresAt <= now) return false;
  return true;
};

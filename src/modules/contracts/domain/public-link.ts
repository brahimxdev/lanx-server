import type { ContractStatus } from "./contract-status.js";

export interface ContractLinkState {
  status: ContractStatus;
  publicTokenRevokedAt: Date | null;
}

export const isContractLinkActive = ({
  status,
  publicTokenRevokedAt,
}: ContractLinkState): boolean =>
  publicTokenRevokedAt === null && status !== "draft" && status !== "void";

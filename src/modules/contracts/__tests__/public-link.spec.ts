import { describe, expect, it } from "vitest";
import type { ContractStatus } from "../domain/contract-status.js";
import { isContractLinkActive } from "../domain/public-link.js";

describe("isContractLinkActive", () => {
  it.each<[ContractStatus, boolean]>([
    ["sent", true],
    ["signed", true],
    ["draft", false],
    ["void", false],
  ])("%s with an unrevoked token → %s", (status, active) => {
    expect(isContractLinkActive({ status, publicTokenRevokedAt: null })).toBe(active);
  });

  it.each<ContractStatus>(["sent", "signed"])("a revoked token on %s is inactive", (status) => {
    expect(isContractLinkActive({ status, publicTokenRevokedAt: new Date(0) })).toBe(false);
  });
});

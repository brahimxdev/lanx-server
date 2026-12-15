import { describe, expect, it } from "vitest";
import { PROPOSAL_STATUSES } from "../domain/proposal-status.js";
import { isPublicLinkActive } from "../domain/public-link.js";

const now = new Date("2027-01-31T23:00:00.000Z");
const before = new Date(now.getTime() - 1);
const after = new Date(now.getTime() + 1);

describe("isPublicLinkActive", () => {
  it.each([
    ["sent", null, true],
    ["sent", after, true],
    ["sent", now, false],
    ["sent", before, false],
    ["accepted", before, true],
    ["declined", before, true],
    ["accepted", null, true],
    ["declined", null, true],
    ["expired", null, false],
    ["expired", after, false],
    ["draft", null, false],
  ] as const)("%s with expiresAt %s → %s", (status, expiresAt, active) => {
    expect(isPublicLinkActive({ status, publicTokenRevokedAt: null, expiresAt }, now)).toBe(active);
  });

  it.each(PROPOSAL_STATUSES)("is inactive once revoked, whatever the status (%s)", (status) => {
    expect(isPublicLinkActive({ status, publicTokenRevokedAt: before, expiresAt: null }, now)).toBe(
      false,
    );
  });
});

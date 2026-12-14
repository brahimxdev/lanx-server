import { describe, expect, it } from "vitest";
import { decideProviderSignIn, type ProviderSignInInput } from "../domain/account-linking.js";

const VERIFIED = { email: "ada@example.com", emailVerified: true };
const OWNER = { id: "user-owner" };
const VERIFIED_USER = { id: "user-local", emailVerifiedAt: new Date("2026-12-01T00:00:00Z") };
const UNVERIFIED_USER = { id: "user-local", emailVerifiedAt: null };

const decide = (input: Partial<ProviderSignInInput>) =>
  decideProviderSignIn({ profile: VERIFIED, identityOwner: null, existingUser: null, ...input });

/** Every row of TRD §5.2. */
describe("decideProviderSignIn", () => {
  it("signs in the user the identity is linked to", () => {
    expect(decide({ identityOwner: OWNER })).toEqual({ kind: "sign-in", userId: OWNER.id });
  });

  it("signs in a linked identity even when the provider no longer vouches for an email", () => {
    expect(
      decide({ identityOwner: OWNER, profile: { emailVerified: false }, existingUser: null }),
    ).toEqual({ kind: "sign-in", userId: OWNER.id });
  });

  it("prefers the linked user over another user with the provider's email", () => {
    expect(decide({ identityOwner: OWNER, existingUser: VERIFIED_USER })).toEqual({
      kind: "sign-in",
      userId: OWNER.id,
    });
  });

  it.each([
    ["missing", { emailVerified: true }],
    ["unverified", { email: "ada@example.com", emailVerified: false }],
    ["missing and unverified", { emailVerified: false }],
  ])("refuses an unlinked identity whose email is %s", (_case, profile) => {
    expect(decide({ profile })).toEqual({ kind: "refuse", code: "AUTH_OIDC_EMAIL_UNVERIFIED" });
    expect(decide({ profile, existingUser: VERIFIED_USER })).toEqual({
      kind: "refuse",
      code: "AUTH_OIDC_EMAIL_UNVERIFIED",
    });
  });

  it("creates a user when no one has the email", () => {
    expect(decide({})).toEqual({ kind: "create" });
  });

  it("links to the local user when both sides verified the email", () => {
    expect(decide({ existingUser: VERIFIED_USER })).toEqual({
      kind: "link",
      userId: VERIFIED_USER.id,
    });
  });

  it("refuses to link to a local user who hasn't verified the email (pre-hijacking)", () => {
    expect(decide({ existingUser: UNVERIFIED_USER })).toEqual({
      kind: "refuse",
      code: "AUTH_OIDC_ACCOUNT_NOT_LINKABLE",
    });
  });

  it("refuses the link flow, which v1 doesn't offer", () => {
    expect(decide({ linkTo: OWNER })).toEqual({ kind: "refuse", code: "FORBIDDEN" });
    expect(decide({ linkTo: OWNER, identityOwner: OWNER })).toEqual({
      kind: "refuse",
      code: "FORBIDDEN",
    });
  });
});

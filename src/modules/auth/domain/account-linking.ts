import { isEmailVerified } from "@/modules/users/domain/email-verification.js";

export const PROVIDER_SIGN_IN_REFUSALS = [
  "AUTH_OIDC_EMAIL_UNVERIFIED",
  "AUTH_OIDC_ACCOUNT_NOT_LINKABLE",
  "FORBIDDEN",
] as const;

export type ProviderSignInRefusal = (typeof PROVIDER_SIGN_IN_REFUSALS)[number];

export type ProviderSignInDecision =
  | { readonly kind: "sign-in"; readonly userId: string }
  | { readonly kind: "create" }
  | { readonly kind: "link"; readonly userId: string }
  | { readonly kind: "refuse"; readonly code: ProviderSignInRefusal };

export interface ProviderSignInInput {
  readonly profile: { readonly email?: string | undefined; readonly emailVerified: boolean };
  readonly identityOwner: { readonly id: string } | null;
  readonly existingUser: { readonly id: string; readonly emailVerifiedAt: Date | null } | null;
  // Set by the package's link flow, which v1 doesn't offer.
  readonly linkTo?: { readonly id: string } | undefined;
}

// Emails link only when both sides verified them, preventing account pre-hijacking.
export const decideProviderSignIn = ({
  profile,
  identityOwner,
  existingUser,
  linkTo,
}: ProviderSignInInput): ProviderSignInDecision => {
  if (linkTo) return { kind: "refuse", code: "FORBIDDEN" };
  if (identityOwner) return { kind: "sign-in", userId: identityOwner.id };
  if (!profile.email || profile.emailVerified !== true) {
    return { kind: "refuse", code: "AUTH_OIDC_EMAIL_UNVERIFIED" };
  }
  if (!existingUser) return { kind: "create" };
  if (isEmailVerified(existingUser)) return { kind: "link", userId: existingUser.id };
  return { kind: "refuse", code: "AUTH_OIDC_ACCOUNT_NOT_LINKABLE" };
};

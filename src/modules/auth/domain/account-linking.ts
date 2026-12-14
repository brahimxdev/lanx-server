import { isEmailVerified } from "@/modules/users/domain/email-verification.js";

/** Why a provider sign-in is refused. Each is a code in `auth.errors.ts`, or a platform one. */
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
  /** What the provider asserted (`OidcProfile`). */
  readonly profile: { readonly email?: string | undefined; readonly emailVerified: boolean };
  /** The user `(provider, subject)` is already linked to, if any. */
  readonly identityOwner: { readonly id: string } | null;
  /** The local user with the provider's email, if any. */
  readonly existingUser: { readonly id: string; readonly emailVerifiedAt: Date | null } | null;
  /** Set by the package's link flow, which v1 doesn't offer (TRD §2). */
  readonly linkTo?: { readonly id: string } | undefined;
}

/**
 * Who a provider sign-in lands on (TRD §5.2). An email links two accounts only when both sides
 * verified it: otherwise someone could register the address first and keep access once its real
 * owner signs in with the provider (account pre-hijacking).
 */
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

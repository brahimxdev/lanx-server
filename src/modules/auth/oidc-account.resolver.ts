import { Injectable } from "@nestjs/common";
import {
  AuthenticationRegistry,
  type OAuthTokens,
  OidcAccountResolver,
  type OidcProfile,
  type OidcResolveContext,
} from "@nestjs/authentication";
import { isUniqueViolation } from "@/core/database/errors/pg-errors.js";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import { Clock } from "@/core/time/index.js";
import { AUTH_PROVIDERS, type AuthProvider } from "@/modules/users/domain/identity.js";
import {
  type ProviderIdentity,
  ProviderIdentityTakenError,
  UsersService,
} from "@/modules/users/users.service.js";
import { AuthErrors } from "./auth.errors.js";
import { decideProviderSignIn, type ProviderSignInRefusal } from "./domain/account-linking.js";

/** `users_name_length_check`. */
const NAME_MAX_LENGTH = 100;
/** A user already has an identity at this provider (one per provider in v1, TRD §4.3). */
const USER_PROVIDER_CONSTRAINT = "user_identities_user_provider_key";
/** One retry absorbs a concurrent callback for the same identity or email (TRD §9 row 16). */
const ATTEMPTS = 2;

const REFUSALS = {
  AUTH_OIDC_EMAIL_UNVERIFIED: AuthErrors.AUTH_OIDC_EMAIL_UNVERIFIED,
  AUTH_OIDC_ACCOUNT_NOT_LINKABLE: AuthErrors.AUTH_OIDC_ACCOUNT_NOT_LINKABLE,
  FORBIDDEN: PlatformErrors.FORBIDDEN,
} as const satisfies Record<ProviderSignInRefusal, unknown>;

const isAuthProvider = (value: string): value is AuthProvider =>
  (AUTH_PROVIDERS as readonly string[]).includes(value);

/** The provider's name, else the email's local part; 1 to 100 code points. */
const displayName = (profile: OidcProfile, email: string): string => {
  const name = profile.name?.trim() || email.split("@")[0] || email;
  return Array.from(name).slice(0, NAME_MAX_LENGTH).join("");
};

const refuse = (code: ProviderSignInRefusal): never => {
  throw new AppException(REFUSALS[code]);
};

/**
 * Maps a provider identity to a Lanx user for `OidcService.finish()`: sign in a linked user,
 * create a verified one, or link a verified local account, as `decideProviderSignIn` says (TRD
 * §5.2). A refusal throws an `AppException`; the callback turns its code into the redirect's
 * `error`.
 */
@Injectable()
export class LanxOidcAccountResolver extends OidcAccountResolver {
  constructor(
    private readonly usersService: UsersService,
    private readonly clock: Clock,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerHandler("oidc", this);
  }

  async resolveUser(
    profile: OidcProfile,
    _tokens: OAuthTokens,
    { linkTo }: OidcResolveContext,
  ): Promise<{ id: string }> {
    if (!isAuthProvider(profile.provider)) {
      throw new Error(`OIDC provider "${profile.provider}" is not an AUTH_PROVIDERS value`);
    }
    const identity: ProviderIdentity = {
      provider: profile.provider,
      subject: profile.subject,
      email: profile.emailVerified && profile.email ? profile.email : null,
    };

    for (let attempt = 1; ; attempt++) {
      try {
        return await this.resolveOnce(profile, identity, linkTo);
      } catch (err) {
        const raced = err instanceof ProviderIdentityTakenError || isUniqueViolation(err);
        if (raced && attempt < ATTEMPTS) continue;
        // Still there after deciding again: the user has another identity at this provider. A
        // concurrent link of this same identity also trips it first, and the retry signs in.
        if (isUniqueViolation(err, USER_PROVIDER_CONSTRAINT)) {
          return refuse("AUTH_OIDC_ACCOUNT_NOT_LINKABLE");
        }
        throw err;
      }
    }
  }

  private async resolveOnce(
    profile: OidcProfile,
    identity: ProviderIdentity,
    linkTo: OidcResolveContext["linkTo"],
  ): Promise<{ id: string }> {
    const linked = await this.usersService.findIdentity(identity.provider, identity.subject);
    const existingUser =
      !linked && profile.email ? await this.usersService.findByEmail(profile.email) : null;

    const decision = decideProviderSignIn({
      profile,
      identityOwner: linked && { id: linked.userId },
      existingUser,
      linkTo,
    });

    switch (decision.kind) {
      case "sign-in":
        return { id: decision.userId };
      case "create": {
        // The decision only creates with a verified email.
        const email = profile.email as string;
        const user = await this.usersService.createFromProvider(
          { email, name: displayName(profile, email), identity },
          this.clock.now(),
        );
        return { id: user.id };
      }
      case "link": {
        const row = await this.usersService.linkIdentity(decision.userId, identity);
        // A concurrent callback linked the identity first: whoever holds it signs in (§5.2 row 1).
        return { id: row.userId };
      }
      case "refuse":
        return refuse(decision.code);
    }
  }
}

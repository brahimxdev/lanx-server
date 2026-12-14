import { Injectable, Logger } from "@nestjs/common";
import {
  EmailVerificationService,
  PasswordHasher,
  PasswordResetService,
  RefreshTokenError,
  SessionService,
  type TokenPair,
  TokenService,
} from "@nestjs/authentication";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import { MailService } from "@/core/mail/index.js";
import { QueueUnavailableError } from "@/core/queues/index.js";
import { Clock } from "@/core/time/index.js";
import { canRequestVerification } from "@/modules/users/domain/email-verification.js";
import { UsersService } from "@/modules/users/users.service.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { AuthErrors } from "./auth.errors.js";
import type { ChangePasswordRequest, SignInRequest, SignUpRequest } from "./auth.schemas.js";
import { CredentialsService } from "./users-credentials.adapter.js";

/** The `sub` of an access token this service just minted, so it needs no verifying. */
const subjectOf = (accessToken: string): string | undefined => {
  const [, payload = ""] = accessToken.split(".");
  const claims: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  const sub = (claims as { sub?: unknown }).sub;
  return typeof sub === "string" ? sub : undefined;
};

export interface UserWithAvatar {
  user: UserRow;
  avatarUrl: string | null;
}

export interface SignedIn {
  tokens: TokenPair;
  user: UserRow;
  avatarUrl: string | null;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly credentials: CredentialsService,
    private readonly tokens: TokenService,
    private readonly sessions: SessionService,
    private readonly usersService: UsersService,
    private readonly mail: MailService,
    private readonly emailVerification: EmailVerificationService,
    private readonly passwordReset: PasswordResetService,
    private readonly passwordHasher: PasswordHasher,
    private readonly clock: Clock,
  ) {}

  /**
   * Creates the account, or emails the owner of the existing one. Says nothing about which: the
   * route answers the same either way (TRD §6, §9 row 3).
   */
  async signUp({ email, password, firstName, lastName, timezone }: SignUpRequest): Promise<void> {
    const { created, user } = await this.credentials.register(email, password, {
      firstName,
      lastName: lastName || null,
      ...(timezone && { timezone }),
    });

    // After commit. A jobs Redis outage loses the mail but not the account (TRD §9 row 23).
    try {
      if (created) {
        await this.mail.sendWelcome({ userId: user.id, to: user.email, name: user.firstName });
        await this.emailVerification.send(user);
      } else {
        await this.mail.sendAccountExists({
          userId: user.id,
          to: user.email,
          now: this.clock.now(),
        });
      }
    } catch (err) {
      if (!(err instanceof QueueUnavailableError)) throw err;
      this.logger.warn(
        `Sign-up mail for user ${user.id} not enqueued: the jobs queue is unavailable`,
      );
    }
  }

  async signIn({ email, password }: SignInRequest): Promise<SignedIn> {
    const user = await this.credentials.verify(email, password);
    if (!user) throw new AppException(PlatformErrors.INVALID_CREDENTIALS);

    await this.credentials.rehashIfNeeded(user, password);
    const tokens = await this.tokens.issue(user.id, {
      method: "password",
      claims: { amr: ["pwd"] },
    });
    return { tokens, user, avatarUrl: await this.usersService.avatarUrlFor(user) };
  }

  /**
   * Spends the refresh token for a new pair (TRD §6). Rotation, reuse detection and concurrent
   * spends are the package's (§9 rows 5 and 6): any refusal, and a deleted user, is
   * `INVALID_TOKEN`.
   */
  async refresh(refreshToken: string): Promise<SignedIn> {
    let tokens: TokenPair;
    try {
      tokens = await this.tokens.refresh(refreshToken);
    } catch (err) {
      if (err instanceof RefreshTokenError) {
        throw new AppException(PlatformErrors.INVALID_TOKEN, { cause: err });
      }
      throw err;
    }

    const userId = subjectOf(tokens.accessToken);
    const user = userId ? await this.usersService.findById(userId) : null;
    if (!user) throw new AppException(PlatformErrors.INVALID_TOKEN);
    return { tokens, user, avatarUrl: await this.usersService.avatarUrlFor(user) };
  }

  /** Revokes the token's family. Unknown tokens are ignored, unrevealed (RFC 7009 §2.2). */
  async signOut(refreshToken: string | undefined): Promise<void> {
    if (refreshToken) await this.tokens.revoke(refreshToken);
  }

  /** Every refresh family and session of the owner. Issued access tokens live out their 15 min. */
  async signOutEverywhere(ownerId: string): Promise<void> {
    await this.tokens.revokeAll(ownerId);
    await this.sessions.revokeAll(ownerId);
  }

  /**
   * Spends a verification link (TRD §6). Unknown, used, expired, or issued for an address the
   * user no longer has → `AUTH_LINK_INVALID` (§9 row 10). A still-valid link on a verified
   * account answers `200` (§9 row 9).
   */
  async verifyEmail(token: string): Promise<UserWithAvatar> {
    const verified = await this.emailVerification.verify(token);
    if (!verified) throw new AppException(AuthErrors.AUTH_LINK_INVALID);
    const user = await this.usersService.getById(verified.userId);
    return { user, avatarUrl: await this.usersService.avatarUrlFor(user) };
  }

  /**
   * Mails a new link (TRD §6). Unlike sign-up, a jobs Redis outage is the caller's `503` (§9 row
   * 23): nothing else happened that the answer would hide.
   */
  async resendVerification(ownerId: string): Promise<void> {
    const user = await this.usersService.getById(ownerId);
    if (!canRequestVerification(user)) {
      throw new AppException(AuthErrors.AUTH_EMAIL_ALREADY_VERIFIED);
    }
    await this.emailVerification.send(user);
  }

  /**
   * Starts a reset (TRD §6). The package answers at once and does the lookup, the token and the
   * mail after the response, so neither the answer nor its timing reveals the account (§9 row 3).
   * It logs its own failures, a jobs Redis outage included (§9 row 23).
   */
  requestPasswordReset(email: string): void {
    this.passwordReset.request(email);
  }

  /**
   * Sets the new password from the link (TRD §6). The package spends the token, revokes every
   * session and refresh family, and marks the email verified (§9 rows 10, 11).
   */
  async confirmPasswordReset(token: string, password: string): Promise<void> {
    const reset = await this.passwordReset.reset(token, password, { signIn: false });
    if (!reset) throw new AppException(AuthErrors.AUTH_LINK_INVALID);
  }

  /**
   * Changes the password with the current one and signs out every other device (TRD §6, §9 row
   * 12). The hash is stored first: if revoking then fails, the new password already works, the
   * error is logged, and the owner can sign out everywhere.
   */
  async changePassword(
    ownerId: string,
    { currentPassword, newPassword }: ChangePasswordRequest,
  ): Promise<SignedIn> {
    const user = await this.usersService.getById(ownerId);
    if (!user.passwordHash) throw new AppException(AuthErrors.AUTH_PASSWORD_NOT_SET);
    if (!(await this.passwordHasher.verify(currentPassword, user.passwordHash))) {
      throw new AppException(PlatformErrors.INVALID_CREDENTIALS);
    }

    await this.usersService.updatePasswordHash(
      ownerId,
      await this.passwordHasher.hash(newPassword),
    );

    try {
      await this.tokens.revokeAll(ownerId);
      await this.sessions.revokeAll(ownerId);
    } catch (err) {
      this.logger.error(
        `Password changed for user ${ownerId}, but revoking its other sign-ins failed`,
        err instanceof Error ? err.stack : undefined,
      );
    }

    const tokens = await this.tokens.issue(ownerId, {
      method: "password",
      claims: { amr: ["pwd"] },
    });
    const updated = await this.usersService.getById(ownerId);
    return { tokens, user: updated, avatarUrl: await this.usersService.avatarUrlFor(updated) };
  }
}

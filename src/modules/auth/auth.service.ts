import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  AUTHENTICATION_MODULE_OPTIONS,
  type AuthenticationModuleOptions,
  EmailVerificationService,
  RefreshTokenError,
  SessionService,
  type TokenPair,
  TokenService,
} from "@nestjs/authentication";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import { MailService } from "@/core/mail/index.js";
import { QueueUnavailableError } from "@/core/queues/index.js";
import { Clock } from "@/core/time/index.js";
import { UsersService } from "@/modules/users/users.service.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import type { SignInRequest, SignUpRequest } from "./auth.schemas.js";
import { CredentialsService } from "./users-credentials.adapter.js";

/** The `sub` of an access token this service just minted, so it needs no verifying. */
const subjectOf = (accessToken: string): string | undefined => {
  const [, payload = ""] = accessToken.split(".");
  const claims: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  const sub = (claims as { sub?: unknown }).sub;
  return typeof sub === "string" ? sub : undefined;
};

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
    @Inject(AUTHENTICATION_MODULE_OPTIONS)
    private readonly authOptions: AuthenticationModuleOptions,
    private readonly clock: Clock,
  ) {}

  /**
   * Creates the account, or emails the owner of the existing one. Says nothing about which: the
   * route answers the same either way (TRD §6, §9 row 3).
   */
  async signUp({ email, password, name, timezone }: SignUpRequest): Promise<void> {
    const { created, user } = await this.credentials.register(email, password, {
      name,
      ...(timezone && { timezone }),
    });

    // After commit. A jobs Redis outage loses the mail but not the account (TRD §9 row 23).
    try {
      if (created) {
        await this.mail.sendWelcome({ userId: user.id, to: user.email, name: user.name });
        // 02-10 configures email verification and makes this unconditional.
        if (this.authOptions.emailVerification) await this.emailVerification.send(user);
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
}

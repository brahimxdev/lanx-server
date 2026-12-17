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
import {
  canRequestVerification,
  isVerificationNoOp,
} from "@/modules/users/domain/email-verification.js";
import { UsersService } from "@/modules/users/users.service.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { AuthErrors } from "./auth.errors.js";
import type { ChangePasswordRequest, SignInRequest, SignUpRequest } from "./auth.schemas.js";
import { ConfirmationCodesService } from "./confirmation-codes.service.js";
import type { SignInContext } from "./sessions/sign-in-context.js";
import { type SignInOptions, UserSessionsService } from "./sessions/user-sessions.service.js";
import { CredentialsService } from "./users-credentials.adapter.js";

// Just minted here, so it needs no verifying.
const subjectOf = (accessToken: string): string | undefined => {
  const [, payload = ""] = accessToken.split(".");
  const claims: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  const sub = (claims as { sub?: unknown }).sub;
  return typeof sub === "string" ? sub : undefined;
};

const PASSWORD_SIGN_IN = {
  method: "password",
  claims: { amr: ["pwd"] },
} as const satisfies SignInOptions;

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
    private readonly handoffSessions: SessionService,
    private readonly userSessions: UserSessionsService,
    private readonly usersService: UsersService,
    private readonly mail: MailService,
    private readonly emailVerification: EmailVerificationService,
    private readonly passwordReset: PasswordResetService,
    private readonly passwordHasher: PasswordHasher,
    private readonly clock: Clock,
    private readonly codes: ConfirmationCodesService,
  ) {}

  // Answers the same whether the email was new or taken (TRD §9 row 3).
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

  async signIn({ email, password }: SignInRequest, context: SignInContext): Promise<SignedIn> {
    const user = await this.credentials.verify(email, password);
    if (!user) throw new AppException(PlatformErrors.INVALID_CREDENTIALS);

    await this.credentials.rehashIfNeeded(user, password);
    const { tokens } = await this.userSessions.signIn(user.id, context, PASSWORD_SIGN_IN);
    return { tokens, user, avatarUrl: await this.usersService.avatarUrlFor(user) };
  }

  // Any refusal, and a deleted user, is INVALID_TOKEN.
  async refresh(refreshToken: string, context: SignInContext): Promise<SignedIn> {
    let tokens: TokenPair;
    try {
      tokens = await this.userSessions.refresh(refreshToken, context);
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

  signOut(refreshToken: string | undefined): Promise<void> {
    return this.userSessions.signOut(refreshToken);
  }

  async signOutEverywhere(ownerId: string): Promise<void> {
    await this.userSessions.revokeAll(ownerId, "sign-out-everywhere");
    await this.tokens.revokeAll(ownerId);
    await this.handoffSessions.revokeAll(ownerId);
  }

  async verifyEmail(token: string): Promise<UserWithAvatar> {
    const verified = await this.emailVerification.verify(token);
    if (!verified) throw new AppException(AuthErrors.AUTH_LINK_INVALID);
    return this.withAvatar(verified.userId);
  }

  // A verified user gets 200 without spending a guess, as a used link does.
  async verifyEmailCode(ownerId: string, code: string): Promise<UserWithAvatar> {
    const user = await this.usersService.getById(ownerId);
    if (isVerificationNoOp(user)) {
      return { user, avatarUrl: await this.usersService.avatarUrlFor(user) };
    }
    const token = await this.codes.redeem(ownerId, "email-verification", code);
    if (!token || !(await this.emailVerification.verify(token))) {
      throw new AppException(AuthErrors.AUTH_CODE_INVALID);
    }
    return this.withAvatar(ownerId);
  }

  // Unlike sign-up, a jobs Redis outage is the caller's 503: nothing else happened that the answer would hide.
  async resendVerification(ownerId: string): Promise<void> {
    const user = await this.usersService.getById(ownerId);
    if (!canRequestVerification(user)) {
      throw new AppException(AuthErrors.AUTH_EMAIL_ALREADY_VERIFIED);
    }
    await this.emailVerification.send(user);
  }

  // The package does the lookup and mail after the response, so neither answer nor timing reveals the account.
  requestPasswordReset(email: string): void {
    this.passwordReset.request(email);
  }

  async confirmPasswordReset(token: string, password: string): Promise<void> {
    const reset = await this.passwordReset.reset(token, password, { signIn: false });
    if (!reset) throw new AppException(AuthErrors.AUTH_LINK_INVALID);
  }

  // Unknown and provider-only accounts get the same 400 as a wrong code.
  async confirmPasswordResetCode(email: string, code: string, password: string): Promise<void> {
    const user = await this.usersService.findByEmail(email);
    const token = user?.passwordHash
      ? await this.codes.redeem(user.id, "password-reset", code)
      : null;
    if (!token || !(await this.passwordReset.reset(token, password, { signIn: false }))) {
      throw new AppException(AuthErrors.AUTH_CODE_INVALID);
    }
  }

  // The hash is stored first: if revoking fails, the new password already works and the owner can sign out everywhere.
  async changePassword(
    ownerId: string,
    { currentPassword, newPassword }: ChangePasswordRequest,
    context: SignInContext,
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
      await this.userSessions.revokeAll(ownerId, "password-changed");
      await this.tokens.revokeAll(ownerId);
      await this.handoffSessions.revokeAll(ownerId);
    } catch (err) {
      this.logger.error(
        `Password changed for user ${ownerId}, but revoking its other sign-ins failed`,
        err instanceof Error ? err.stack : undefined,
      );
    }

    const { tokens } = await this.userSessions.signIn(ownerId, context, PASSWORD_SIGN_IN);
    const updated = await this.usersService.getById(ownerId);
    return { tokens, user: updated, avatarUrl: await this.usersService.avatarUrlFor(updated) };
  }

  private async withAvatar(userId: string): Promise<UserWithAvatar> {
    const user = await this.usersService.getById(userId);
    return { user, avatarUrl: await this.usersService.avatarUrlFor(user) };
  }
}

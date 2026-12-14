import { Injectable } from "@nestjs/common";
import {
  AuthenticationRegistry,
  EmailVerificationHandler,
  type EmailVerificationLink,
} from "@nestjs/authentication";
import type { AuthenticatedUser } from "@/core/http/index.js";
import { MailService } from "@/core/mail/index.js";
import { Clock } from "@/core/time/index.js";
import { UsersService } from "@/modules/users/users.service.js";

/**
 * The app's side of the package's email verification (TRD §5.1): mails the link and records the
 * verified address. The package owns the token (256-bit, hashed, single use, 24 h, bound to the
 * address it was sent to).
 */
@Injectable()
export class LanxEmailVerificationHandler extends EmailVerificationHandler {
  constructor(
    private readonly usersService: UsersService,
    private readonly mail: MailService,
    private readonly clock: Clock,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerHandler("emailVerification", this);
  }

  /** Enqueues the mail. A jobs Redis outage throws `QueueUnavailableError` to the caller. */
  async send({ userId, email, url }: EmailVerificationLink): Promise<void> {
    const user = await this.usersService.getById(userId);
    await this.mail.sendVerifyEmail({ to: email, name: user.firstName, url });
  }

  markVerified(userId: string, email: string): Promise<boolean> {
    return this.usersService.markEmailVerified(userId, email, this.clock.now());
  }

  /** `request.user` as `LanxJwtProvider` builds it. */
  override isVerified(user: AuthenticatedUser): boolean {
    return user.emailVerified;
  }
}

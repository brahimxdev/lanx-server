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
import { ConfirmationCodesService } from "./confirmation-codes.service.js";

@Injectable()
export class LanxEmailVerificationHandler extends EmailVerificationHandler {
  constructor(
    private readonly usersService: UsersService,
    private readonly mail: MailService,
    private readonly clock: Clock,
    private readonly codes: ConfirmationCodesService,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerHandler("emailVerification", this);
  }

  // A jobs Redis outage throws QueueUnavailableError to the caller.
  async send({ userId, email, url, expiresAt }: EmailVerificationLink): Promise<void> {
    const user = await this.usersService.getById(userId);
    const code = await this.codes.issue({
      userId,
      purpose: "email-verification",
      url,
      expiresAt,
    });
    await this.mail.sendVerifyEmail({ to: email, name: user.firstName, url, code });
  }

  markVerified(userId: string, email: string): Promise<boolean> {
    return this.usersService.markEmailVerified(userId, email, this.clock.now());
  }

  override isVerified(user: AuthenticatedUser): boolean {
    return user.emailVerified;
  }
}

import { Injectable } from "@nestjs/common";
import {
  AuthenticationRegistry,
  PasswordResetHandler,
  type PasswordResetAccount,
  type PasswordResetLink,
} from "@nestjs/authentication";
import { MailService } from "@/core/mail/index.js";
import { UsersService } from "@/modules/users/users.service.js";
import { ConfirmationCodesService } from "./confirmation-codes.service.js";
import { UserSessionsService } from "./sessions/user-sessions.service.js";

@Injectable()
export class LanxPasswordResetHandler extends PasswordResetHandler {
  constructor(
    private readonly usersService: UsersService,
    private readonly mail: MailService,
    private readonly userSessions: UserSessionsService,
    private readonly codes: ConfirmationCodesService,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerHandler("passwordReset", this);
  }

  // Provider-only accounts get null: v1 has no way to set a first password.
  async findUser(email: string): Promise<PasswordResetAccount | null> {
    const user = await this.usersService.findByEmail(email);
    if (!user?.passwordHash) return null;
    return { id: user.id, email: user.email, passwordHash: user.passwordHash };
  }

  // A failure is the package's to log: the request already answered.
  async send({ userId, email, url, expiresAt }: PasswordResetLink): Promise<void> {
    const code = await this.codes.issue({ userId, purpose: "password-reset", url, expiresAt });
    await this.mail.sendPasswordReset({ to: email, url, code });
  }

  async updatePassword(userId: string, passwordHash: string): Promise<void> {
    await this.usersService.updatePasswordHash(userId, passwordHash);
    await this.userSessions.revokeAll(userId, "password-changed");
  }
}

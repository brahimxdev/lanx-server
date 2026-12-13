import { Injectable } from "@nestjs/common";
import {
  AuthenticationRegistry,
  PasswordResetHandler,
  type PasswordResetAccount,
  type PasswordResetLink,
} from "@nestjs/authentication";
import { MailService } from "@/core/mail/index.js";
import { UsersService } from "@/modules/users/users.service.js";

/**
 * The app's side of the package's password reset (TRD §6): finds the account, mails the link and
 * stores the new hash. The package owns the token (256-bit, hashed, single use, 30 min, bound to
 * the address and to the password it replaces) and revokes every sign-in on reset.
 */
@Injectable()
export class LanxPasswordResetHandler extends PasswordResetHandler {
  constructor(
    private readonly usersService: UsersService,
    private readonly mail: MailService,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerHandler("passwordReset", this);
  }

  /**
   * `null` for an unknown email and for a provider-only account: those sign in with their
   * provider, and v1 has no way to set a first password (TRD §14 question 7).
   */
  async findUser(email: string): Promise<PasswordResetAccount | null> {
    const user = await this.usersService.findByEmail(email);
    if (!user?.passwordHash) return null;
    return { id: user.id, email: user.email, passwordHash: user.passwordHash };
  }

  /** Enqueues the mail. A failure is the package's to log: the request already answered. */
  async send({ email, url }: PasswordResetLink): Promise<void> {
    await this.mail.sendPasswordReset({ to: email, url });
  }

  async updatePassword(userId: string, passwordHash: string): Promise<void> {
    await this.usersService.updatePasswordHash(userId, passwordHash);
  }
}

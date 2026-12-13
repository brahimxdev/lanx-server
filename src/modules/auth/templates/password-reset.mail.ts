import { Injectable } from "@nestjs/common";
import { html, type Mailable, type MailContent } from "@nestjs/mail";

export interface PasswordResetMailData {
  /** `FRONTEND_DOMAIN/reset-password?token=…`, built by `PasswordResetService`. */
  url: string;
}

/**
 * The password reset link (TRD §8). The link lives 30 minutes (`PASSWORD_RESET_TTL` in
 * `auth.config.ts`); the web app's page asks for the new password and POSTs it with the token.
 */
@Injectable()
export class PasswordResetMail implements Mailable<PasswordResetMailData> {
  render({ url }: PasswordResetMailData): MailContent {
    return {
      subject: "Reset your Lanx password",
      html: html`<p>Hi,</p>
        <p>Someone asked to reset the password for your Lanx account.</p>
        <p><a href="${url}">Choose a new password</a></p>
        <p>This link expires in 30 minutes and works once.</p>
        <p>If you didn't ask for this, you can ignore this email: your password hasn't changed.</p>`,
    };
  }
}

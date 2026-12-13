import { Injectable } from "@nestjs/common";
import { html, type Mailable, type MailContent } from "@nestjs/mail";

export interface VerifyEmailMailData {
  name: string;
  /** `FRONTEND_DOMAIN/verify-email?token=…`, built by `EmailVerificationService`. */
  url: string;
}

/**
 * The email verification link (TRD §8). The link lives 24 hours (`EMAIL_VERIFICATION_TTL` in
 * `auth.config.ts`); the web app's page POSTs the token back.
 */
@Injectable()
export class VerifyEmailMail implements Mailable<VerifyEmailMailData> {
  render({ name, url }: VerifyEmailMailData): MailContent {
    return {
      subject: "Verify your email for Lanx",
      html: html`<p>Hi ${name},</p>
        <p>Confirm this is your email address to finish setting up your Lanx account.</p>
        <p><a href="${url}">Verify my email</a></p>
        <p>This link expires in 24 hours.</p>
        <p>If you didn't sign up for Lanx, you can ignore this email.</p>`,
    };
  }
}

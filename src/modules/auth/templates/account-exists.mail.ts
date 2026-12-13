import { Inject, Injectable } from "@nestjs/common";
import { html, type Mailable, type MailContent } from "@nestjs/mail";
import { authConfig, type AuthConfig } from "@/config/index.js";

/** Nothing but the recipient: the mail carries no token and no detail about the attempt. */
export type AccountExistsMailData = Record<string, never>;

/** Sent when someone signs up with an email that already has an account (TRD §8). */
@Injectable()
export class AccountExistsMail implements Mailable<AccountExistsMailData> {
  constructor(@Inject(authConfig.KEY) private readonly auth: AuthConfig) {}

  render(): MailContent {
    const { signIn, forgotPassword } = this.auth.frontEndUrls;
    return {
      subject: "Someone tried to sign up with your email",
      html: html`<p>Hi,</p>
        <p>
          Someone tried to create a Lanx account with this email address, which already has one.
        </p>
        <p>
          <a href="${signIn}">Sign in here</a>, or
          <a href="${forgotPassword}">reset your password</a> if you've forgotten it.
        </p>
        <p>If this wasn't you, you can ignore this email. Your account hasn't changed.</p>`,
    };
  }
}

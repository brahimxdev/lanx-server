import { Injectable } from "@nestjs/common";
import { html, type Mailable, type MailContent } from "@nestjs/mail";

export interface PasswordResetMailData {
  url: string;
  code: string;
}

@Injectable()
export class PasswordResetMail implements Mailable<PasswordResetMailData> {
  render({ url, code }: PasswordResetMailData): MailContent {
    return {
      subject: "Reset your Lanx password",
      html: html`<p>Hi,</p>
        <p>Someone asked to reset the password for your Lanx account.</p>
        <p>Enter this code in Lanx to choose a new password:</p>
        <p style="font-size:24px;font-weight:bold;letter-spacing:4px">${code}</p>
        <p>The code expires in 15 minutes. Or use this link, which expires in 30 minutes:</p>
        <p><a href="${url}">Choose a new password</a></p>
        <p>The code and the link work once, and using one cancels the other.</p>
        <p>
          If you didn't ask for this, you can ignore this email: your password hasn't changed.
        </p>`,
    };
  }
}

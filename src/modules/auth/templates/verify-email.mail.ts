import { Injectable } from "@nestjs/common";
import { html, type Mailable, type MailContent } from "@nestjs/mail";

export interface VerifyEmailMailData {
  name: string;
  url: string;
  code: string;
}

@Injectable()
export class VerifyEmailMail implements Mailable<VerifyEmailMailData> {
  render({ name, url, code }: VerifyEmailMailData): MailContent {
    return {
      subject: "Verify your email for Lanx",
      html: html`<p>Hi ${name},</p>
        <p>Confirm this is your email address to finish setting up your Lanx account.</p>
        <p>Enter this code in Lanx:</p>
        <p style="font-size:24px;font-weight:bold;letter-spacing:4px">${code}</p>
        <p>The code expires in 15 minutes. Or use this link, which expires in 24 hours:</p>
        <p><a href="${url}">Verify my email</a></p>
        <p>If you didn't sign up for Lanx, you can ignore this email.</p>`,
    };
  }
}

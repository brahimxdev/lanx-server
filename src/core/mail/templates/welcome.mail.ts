import { Injectable } from "@nestjs/common";
import { html, type Mailable, type MailContent } from "@nestjs/mail";

export interface WelcomeMailData {
  name: string;
}

// Parked here until the users module exists: templates belong to the feature that sends them.
@Injectable()
export class WelcomeMail implements Mailable<WelcomeMailData> {
  render({ name }: WelcomeMailData): MailContent {
    return {
      subject: `Welcome to Lanx, ${name}`,
      html: html`<p>Hi ${name},</p>
        <p>Welcome to Lanx. We're glad you're here.</p>`,
    };
  }
}

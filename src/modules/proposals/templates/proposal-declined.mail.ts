import { Injectable } from "@nestjs/common";
import { html, type Mailable, type MailContent } from "@nestjs/mail";

export interface ProposalDeclinedMailData {
  clientName: string;
  title: string;
  number: string;
  reason: string | null;
  url: string;
}

@Injectable()
export class ProposalDeclinedMail implements Mailable<ProposalDeclinedMailData> {
  render({ clientName, title, number, reason, url }: ProposalDeclinedMailData): MailContent {
    return {
      subject: `${clientName} declined ${number} — ${title}`,
      html: html`<p>${clientName} declined your proposal ${number} — ${title}.</p>
        ${reason && html`<p>Their reason: ${reason}</p>`}
        <p><a href="${url}">View proposal</a></p>`,
    };
  }
}

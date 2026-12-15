import { Injectable } from "@nestjs/common";
import { html, type Mailable, type MailContent } from "@nestjs/mail";

export interface ProposalAcceptedMailData {
  clientName: string;
  title: string;
  number: string;
  acceptedByName: string;
  acceptedAt: string;
  total: string;
  url: string;
}

@Injectable()
export class ProposalAcceptedMail implements Mailable<ProposalAcceptedMailData> {
  render({
    clientName,
    title,
    number,
    acceptedByName,
    acceptedAt,
    total,
    url,
  }: ProposalAcceptedMailData): MailContent {
    return {
      subject: `${clientName} accepted ${number} — ${title}`,
      html: html`<p>${clientName} accepted your proposal ${number} — ${title}.</p>
        <p>Accepted by ${acceptedByName} on ${acceptedAt}.<br />Total: ${total}</p>
        <p>A contract draft will follow.</p>
        <p><a href="${url}">View proposal</a></p>`,
    };
  }
}

import { Injectable } from "@nestjs/common";
import { html, type Mailable, type MailContent } from "@nestjs/mail";

export interface ProposalSentMailData {
  businessName: string;
  title: string;
  number: string;
  total: string;
  validUntil: string | null;
  url: string;
}

@Injectable()
export class ProposalSentMail implements Mailable<ProposalSentMailData> {
  render({
    businessName,
    title,
    number,
    total,
    validUntil,
    url,
  }: ProposalSentMailData): MailContent {
    return {
      subject: `${businessName} sent you a proposal: ${title}`,
      html: html`<p>${businessName} sent you a proposal.</p>
        <p><strong>${title}</strong><br />Proposal ${number}<br />Total: ${total}</p>
        ${validUntil && html`<p>Valid until ${validUntil}.</p>`}
        <p><a href="${url}">View proposal</a></p>
        <p>Reply to this email to contact ${businessName}.</p>`,
    };
  }
}

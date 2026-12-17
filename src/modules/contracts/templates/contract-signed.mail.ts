import { Injectable } from "@nestjs/common";
import { html, type Mailable, type MailContent } from "@nestjs/mail";
import { formatInstantIn } from "@/modules/proposals/domain/mail-format.js";

export interface ContractSignedMailData {
  recipient: "owner" | "client";
  number: string;
  title: string;
  clientName: string;
  signedByName: string;
  signedAt: string;
  timezone: string;
  url: string;
}

@Injectable()
export class ContractSignedMail implements Mailable<ContractSignedMailData> {
  render({
    recipient,
    number,
    title,
    clientName,
    signedByName,
    signedAt,
    timezone,
    url,
  }: ContractSignedMailData): MailContent {
    const signedOn = formatInstantIn(new Date(signedAt), timezone);
    return {
      subject: `${number} — ${title} is signed`,
      html: html`<p><strong>${title}</strong><br />Contract ${number} with ${clientName}</p>
        <p>${signedByName} signed on ${signedOn}. Both parties have now signed.</p>
        <p>The signed PDF is attached.</p>
        <p>
          <a href="${url}">${recipient === "owner" ? "View contract" : "View signed contract"}</a>
        </p>`,
    };
  }
}

import { Injectable } from "@nestjs/common";
import { html, type Mailable, type MailContent } from "@nestjs/mail";
import { formatMoney } from "@/core/money/index.js";
import type { CurrencyCode } from "@/core/reference/index.js";

export interface ContractSentMailData {
  businessName: string;
  ownerName: string;
  number: string;
  title: string;
  totalAmount: number;
  currency: CurrencyCode;
  url: string;
}

@Injectable()
export class ContractSentMail implements Mailable<ContractSentMailData> {
  render({
    businessName,
    ownerName,
    number,
    title,
    totalAmount,
    currency,
    url,
  }: ContractSentMailData): MailContent {
    return {
      subject: `${businessName} sent you a contract to sign: ${title}`,
      html: html`<p>${businessName} sent you a contract to sign.</p>
        <p>
          <strong>${title}</strong><br />Contract ${number}<br />Total before tax:
          ${formatMoney(totalAmount, currency)}
        </p>
        <p>${ownerName} has signed.</p>
        <p><a href="${url}">Review and sign</a></p>
        <p>Reply to this email to contact ${businessName}.</p>`,
    };
  }
}

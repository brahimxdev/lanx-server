import { Injectable } from "@nestjs/common";
import { html, type Mailable, type MailContent } from "@nestjs/mail";
import { formatMoney } from "@/core/money/index.js";
import type { CurrencyCode } from "@/core/reference/index.js";

export interface InvoiceDraftedMailData {
  number: string;
  milestoneTitle: string;
  clientName: string;
  total: number;
  currency: CurrencyCode;
  url: string;
}

@Injectable()
export class InvoiceDraftedMail implements Mailable<InvoiceDraftedMailData> {
  render({
    number,
    milestoneTitle,
    clientName,
    total,
    currency,
    url,
  }: InvoiceDraftedMailData): MailContent {
    return {
      subject: `${number} for ${clientName} is ready to send`,
      html: html`<p>
          <strong>${milestoneTitle}</strong> is due, so we drafted its invoice for ${clientName}.
        </p>
        <p>Invoice ${number}<br />Total: ${formatMoney(total, currency)}</p>
        <p>${clientName} hasn't received it yet. Review the draft and send it when you're ready.</p>
        <p><a href="${url}">Review and send</a></p>`,
    };
  }
}

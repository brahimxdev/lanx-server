import { Injectable } from "@nestjs/common";
import { html, type Mailable, type MailContent } from "@nestjs/mail";
import { formatDateOn } from "@/core/mail/index.js";
import { formatMoney } from "@/core/money/index.js";
import type { CurrencyCode } from "@/core/reference/index.js";

export interface InvoiceSentMailData {
  businessName: string;
  number: string;
  amountDue: number;
  currency: CurrencyCode;
  dueOn: string;
  url: string;
}

@Injectable()
export class InvoiceSentMail implements Mailable<InvoiceSentMailData> {
  render({
    businessName,
    number,
    amountDue,
    currency,
    dueOn,
    url,
  }: InvoiceSentMailData): MailContent {
    return {
      subject: `Invoice ${number} from ${businessName}`,
      html: html`<p>${businessName} sent you an invoice.</p>
        <p>
          Invoice ${number}<br />Amount due: ${formatMoney(amountDue, currency)}<br />Due:
          ${formatDateOn(dueOn)}
        </p>
        <p>The PDF is attached.</p>
        <p><a href="${url}">View invoice</a></p>
        <p>Reply to this email to contact ${businessName}.</p>`,
    };
  }
}

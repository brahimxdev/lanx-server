import { formatDateOn } from "@/core/mail/index.js";
import { formatMoney } from "@/core/money/index.js";
import { html, type SafeHtml } from "@/core/pdf/index.js";
import type { CurrencyCode } from "@/core/reference/index.js";
import type { ClientSnapshot, SenderSnapshot } from "../invoices.schemas.js";

export interface InvoicePdfLine {
  description: string;
  quantity: number;
  unitAmount: number;
  amount: number;
}

export interface InvoicePdfView {
  number: string;
  issuedOn: string;
  dueOn: string;
  currency: CurrencyCode;
  lines: InvoicePdfLine[];
  subtotal: number;
  discount: number;
  taxRateBps: number;
  tax: number;
  total: number;
  notes: string | null;
  client: ClientSnapshot;
  sender: SenderSnapshot;
  logoDataUri: string | null;
}

type Address = ClientSnapshot["address"];

const STYLE = html`<style>
  @page {
    margin: 18mm 16mm;
  }
  body {
    font-family: Helvetica, Arial, sans-serif;
    font-size: 10.5pt;
    color: #1a1a1a;
    line-height: 1.45;
  }
  h1 {
    font-size: 18pt;
    margin: 0 0 4pt;
  }
  h2 {
    font-size: 12pt;
    margin: 18pt 0 6pt;
    border-bottom: 1px solid #ddd;
    padding-bottom: 3pt;
  }
  .muted {
    color: #666;
  }
  .logo {
    max-height: 48pt;
    max-width: 160pt;
    margin-bottom: 10pt;
  }
  .parties {
    display: flex;
    gap: 24pt;
    margin-top: 14pt;
  }
  .parties > div {
    flex: 1;
  }
  .text {
    white-space: pre-wrap;
  }
  table {
    width: 100%;
    border-collapse: collapse;
  }
  th,
  td {
    text-align: left;
    padding: 4pt 6pt;
    border-bottom: 1px solid #eee;
    vertical-align: top;
  }
  td.amount,
  th.amount {
    text-align: right;
    white-space: nowrap;
  }
  tr {
    break-inside: avoid;
  }
  tfoot {
    display: table-row-group;
  }
</style>`;

const addressLines = (address: Address): SafeHtml => {
  const cityLine = [address.city, address.region, address.postalCode].filter(Boolean).join(", ");
  const lines = [address.line1, address.line2, cityLine, address.country].filter(
    (line): line is string => Boolean(line),
  );
  return html`${lines.map((line) => html`<div>${line}</div>`)}`;
};

const party = (
  label: string,
  name: string,
  extra: string | null,
  email: string,
  address: Address,
  taxId: string | null,
): SafeHtml =>
  html`<div>
    <div class="muted">${label}</div>
    <strong>${name}</strong>
    ${extra && html`<div>${extra}</div>`}
    <div>${email}</div>
    ${addressLines(address)} ${taxId && html`<div>Tax ID: ${taxId}</div>`}
  </div>`;

const lineItems = (view: InvoicePdfView): SafeHtml => {
  const money = (amount: number) => formatMoney(amount, view.currency);
  const rows = view.lines.map(
    (line) =>
      html`<tr>
        <td class="text">${line.description}</td>
        <td class="amount">${line.quantity}</td>
        <td class="amount">${money(line.unitAmount)}</td>
        <td class="amount">${money(line.amount)}</td>
      </tr>`,
  );
  const totalRow = (label: string, amount: string): SafeHtml =>
    html`<tr>
      <td colspan="3">${label}</td>
      <td class="amount">${amount}</td>
    </tr>`;
  return html`<table>
    <thead>
      <tr>
        <th>Description</th>
        <th class="amount">Quantity</th>
        <th class="amount">Unit price</th>
        <th class="amount">Amount</th>
      </tr>
    </thead>
    <tbody>
      ${rows}
    </tbody>
    <tfoot>
      ${totalRow("Subtotal", money(view.subtotal))}
      ${view.discount > 0 && totalRow("Discount", `-${money(view.discount)}`)}
      ${view.taxRateBps > 0 && totalRow(`Tax (${(view.taxRateBps / 100).toFixed(2)}%)`, money(view.tax))}
      <tr>
        <td colspan="3"><strong>Total due</strong></td>
        <td class="amount"><strong>${money(view.total)}</strong></td>
      </tr>
    </tfoot>
  </table>`;
};

export const renderInvoicePdf = (view: InvoicePdfView): SafeHtml => {
  const { sender, client } = view;
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <title>Invoice ${view.number}</title>
        ${STYLE}
      </head>
      <body>
        ${view.logoDataUri && html`<img class="logo" src="${view.logoDataUri}" alt="" />`}
        <h1>Invoice ${view.number}</h1>
        <div class="muted">Issued ${formatDateOn(view.issuedOn)}</div>
        <div><strong>Due ${formatDateOn(view.dueOn)}</strong></div>
        <div class="parties">
          ${party("From", sender.businessName, sender.legalName, sender.email, sender.address, sender.taxId)}
          ${party("To", client.displayName, client.companyName, client.email, client.address, client.taxId)}
        </div>

        <h2>Items</h2>
        ${lineItems(view)}
        ${
          view.notes &&
          html`<h2>Notes</h2>
            <div class="text">${view.notes}</div>`
        }
      </body>
    </html>`;
};

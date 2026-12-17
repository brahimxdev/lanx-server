import { applyRateBps, formatMoney } from "@/core/money/index.js";
import { html, type SafeHtml } from "@/core/pdf/index.js";
import type { CurrencyCode } from "@/core/reference/index.js";
import { formatDateOn, formatInstantIn } from "@/modules/proposals/domain/mail-format.js";
import type { ClientSnapshot, ScheduleItem, SenderSnapshot } from "../contracts.schemas.js";
import type { SignerParty } from "../domain/signature.js";

export interface ContractPdfSignature {
  party: SignerParty;
  name: string;
  email: string;
  signedAt: Date;
  ip: string | null;
  userAgent: string | null;
  consentVersion: string;
}

export interface ContractPdfView {
  number: string;
  revision: number;
  title: string;
  scope: string | null;
  terms: string | null;
  currency: CurrencyCode;
  taxRateBps: number;
  totalAmount: number;
  milestones: ScheduleItem[];
  contentHash: string;
  client: ClientSnapshot;
  sender: SenderSnapshot;
  logoDataUri: string | null;
  signatures: ContractPdfSignature[];
  timeZone: string;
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
  .signature {
    margin-top: 10pt;
  }
  .audit {
    page-break-before: always;
  }
  .audit dl {
    display: grid;
    grid-template-columns: 110pt 1fr;
    gap: 2pt 8pt;
    margin: 0 0 12pt;
  }
  .audit dt {
    color: #666;
  }
  .audit dd {
    margin: 0;
    word-break: break-all;
  }
  .hash {
    font-family: "Courier New", monospace;
    word-break: break-all;
  }
</style>`;

const PARTY_LABEL: Record<SignerParty, string> = { owner: "Provider", client: "Client" };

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

const schedule = (view: ContractPdfView): SafeHtml => {
  const money = (amount: number) => formatMoney(amount, view.currency);
  const tax = applyRateBps(view.totalAmount, view.taxRateBps);
  const rows = view.milestones.map(
    (m) =>
      html`<tr>
        <td>
          <strong>${m.title}</strong
          >${m.description && html`<div class="muted">${m.description}</div>`}
        </td>
        <td>${m.dueOn ? formatDateOn(m.dueOn) : "—"}</td>
        <td class="amount">${money(m.amount)}</td>
      </tr>`,
  );
  return html`<table>
    <thead>
      <tr>
        <th>Item</th>
        <th>Due</th>
        <th class="amount">Amount</th>
      </tr>
    </thead>
    <tbody>
      ${rows}
    </tbody>
    <tfoot>
      <tr>
        <td colspan="2">Total before tax</td>
        <td class="amount">${money(view.totalAmount)}</td>
      </tr>
      ${
        view.taxRateBps > 0 &&
        html`<tr>
            <td colspan="2">Tax (${(view.taxRateBps / 100).toFixed(2)}%)</td>
            <td class="amount">${money(tax)}</td>
          </tr>
          <tr>
            <td colspan="2"><strong>Total</strong></td>
            <td class="amount"><strong>${money(view.totalAmount + tax)}</strong></td>
          </tr>`
      }
    </tfoot>
  </table>`;
};

const signatureBlock = (signature: ContractPdfSignature, timeZone: string): SafeHtml =>
  html`<div class="signature">
    <div class="muted">${PARTY_LABEL[signature.party]}</div>
    <strong>${signature.name}</strong>
    <div>Signed electronically on ${formatInstantIn(signature.signedAt, timeZone)}</div>
  </div>`;

const auditEntry = (signature: ContractPdfSignature, timeZone: string): SafeHtml =>
  html`<dl>
    <dt>Party</dt>
    <dd>${PARTY_LABEL[signature.party]}</dd>
    <dt>Name</dt>
    <dd>${signature.name}</dd>
    <dt>Email</dt>
    <dd>${signature.email}</dd>
    <dt>Signed (UTC)</dt>
    <dd>${signature.signedAt.toISOString()}</dd>
    <dt>Signed (local)</dt>
    <dd>${formatInstantIn(signature.signedAt, timeZone)}</dd>
    <dt>IP address</dt>
    <dd>${signature.ip ?? "Not recorded"}</dd>
    <dt>User agent</dt>
    <dd>${signature.userAgent ?? "Not recorded"}</dd>
    <dt>Consent version</dt>
    <dd>${signature.consentVersion}</dd>
  </dl>`;

export const renderContractPdf = (view: ContractPdfView): SafeHtml => {
  const { sender, client } = view;
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <title>${view.number} — ${view.title}</title>
        ${STYLE}
      </head>
      <body>
        <section>
          ${view.logoDataUri && html`<img class="logo" src="${view.logoDataUri}" alt="" />`}
          <div class="muted">Contract ${view.number} · Revision ${view.revision}</div>
          <h1>${view.title}</h1>
          <div class="parties">
            ${party("From", sender.businessName, sender.legalName, sender.email, sender.address, sender.taxId)}
            ${party("To", client.displayName, client.companyName, client.email, client.address, client.taxId)}
          </div>

          ${
            view.scope &&
            html`<h2>Scope</h2>
              <div class="text">${view.scope}</div>`
          }

          <h2>Payment schedule</h2>
          ${schedule(view)}
          ${
            view.terms &&
            html`<h2>Terms</h2>
              <div class="text">${view.terms}</div>`
          }

          <h2>Signatures</h2>
          ${view.signatures.map((s) => signatureBlock(s, view.timeZone))}
        </section>

        <section class="audit">
          <h1>Audit trail</h1>
          <div class="muted">Contract ${view.number} · Revision ${view.revision}</div>
          <h2>Signatures</h2>
          ${view.signatures.map((s) => auditEntry(s, view.timeZone))}
          <h2>Document</h2>
          <dl>
            <dt>Contract</dt>
            <dd>${view.number}</dd>
            <dt>Revision</dt>
            <dd>${view.revision}</dd>
            <dt>Content hash</dt>
            <dd class="hash">SHA-256 ${view.contentHash}</dd>
          </dl>
        </section>
      </body>
    </html>`;
};

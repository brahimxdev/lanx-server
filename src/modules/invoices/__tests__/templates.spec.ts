import { describe, expect, it } from "vitest";
import { formatDateOn } from "@/core/mail/index.js";
import {
  InvoiceDraftedMail,
  type InvoiceDraftedMailData,
} from "../templates/invoice-drafted.mail.js";
import { InvoiceSentMail, type InvoiceSentMailData } from "../templates/invoice-sent.mail.js";

const HOSTILE = `<script>alert("x")</script> & Co`;
const ESCAPED = "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; Co";

describe("InvoiceDraftedMail", () => {
  const data: InvoiceDraftedMailData = {
    number: "INV-0001",
    milestoneTitle: "Deposit",
    clientName: "Globex",
    total: 96750,
    currency: "USD",
    url: "https://app.lanx.example/invoices/0193f3c2",
  };
  const render = (overrides: Partial<InvoiceDraftedMailData> = {}) =>
    new InvoiceDraftedMail().render({ ...data, ...overrides });

  it("renders the subject, milestone, client, number, total and link", () => {
    const { subject, html } = render();
    const body = String(html);

    expect(subject).toBe("INV-0001 for Globex is ready to send");
    expect(body).toContain("Deposit");
    expect(body).toContain("Globex");
    expect(body).toContain("INV-0001");
    expect(body).toContain("$967.50");
    expect(body).toContain(`href="${data.url}"`);
    expect(body).toContain("Review and send");
  });

  it.each([
    ["EUR", "€967.50"],
    ["JPY", "¥96,750"],
  ] as const)("renders the total in %s", (currency, formatted) => {
    expect(String(render({ currency }).html)).toContain(formatted);
  });

  it("escapes owner-typed values", () => {
    const body = String(
      render({ milestoneTitle: HOSTILE, clientName: HOSTILE, number: HOSTILE }).html,
    );

    expect(body).not.toContain("<script>");
    expect(body.split(ESCAPED)).toHaveLength(5);
  });
});

describe("InvoiceSentMail", () => {
  const data: InvoiceSentMailData = {
    businessName: "Studio Nine",
    number: "INV-0001",
    amountDue: 96750,
    currency: "USD",
    dueOn: "2027-04-01",
    url: "https://app.lanx.example/p/invoices/token",
  };
  const render = (overrides: Partial<InvoiceSentMailData> = {}) =>
    new InvoiceSentMail().render({ ...data, ...overrides });

  it("renders the subject, number, amount due, due date and link", () => {
    const { subject, html } = render();
    const body = String(html);

    expect(subject).toBe("Invoice INV-0001 from Studio Nine");
    for (const value of ["INV-0001", "$967.50", formatDateOn("2027-04-01"), `href="${data.url}"`]) {
      expect(body).toContain(value);
    }
  });

  it("escapes owner-typed values", () => {
    const body = String(render({ businessName: HOSTILE }).html);

    expect(body).not.toContain("<script>");
    expect(body.split(ESCAPED)).toHaveLength(3);
  });
});

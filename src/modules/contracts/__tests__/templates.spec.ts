import { describe, expect, it } from "vitest";
import { ContractSentMail, type ContractSentMailData } from "../templates/contract-sent.mail.js";
import {
  ContractSignedMail,
  type ContractSignedMailData,
} from "../templates/contract-signed.mail.js";

const HOSTILE = `<script>alert("x")</script> & Co`;
const ESCAPED = "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; Co";

describe("ContractSentMail", () => {
  const data: ContractSentMailData = {
    businessName: "Acme Studio",
    ownerName: "Sam Owner",
    number: "CON-0001",
    title: "Brand refresh agreement",
    totalAmount: 190000,
    currency: "USD",
    url: "https://app.lanx.example/p/contracts/abc",
  };
  const render = (overrides: Partial<ContractSentMailData> = {}) =>
    new ContractSentMail().render({ ...data, ...overrides });

  it("renders the subject, number, total, owner signature and link", () => {
    const { subject, html } = render();
    const body = String(html);

    expect(subject).toBe("Acme Studio sent you a contract to sign: Brand refresh agreement");
    expect(body).toContain("CON-0001");
    expect(body).toContain("Total before tax:");
    expect(body).toContain("$1,900.00");
    expect(body).toContain("Sam Owner has signed.");
    expect(body).toContain(`href="${data.url}"`);
  });

  it.each([
    ["EUR", 190000, "€1,900.00"],
    ["JPY", 190000, "¥190,000"],
  ] as const)("renders the total in %s", (currency, totalAmount, formatted) => {
    expect(String(render({ currency, totalAmount }).html)).toContain(formatted);
  });

  it("leaves out scope and terms", () => {
    const body = String(render().html);

    expect(body).not.toMatch(/scope|terms/i);
  });

  it("escapes owner-typed values", () => {
    const body = String(
      render({ businessName: HOSTILE, ownerName: HOSTILE, title: HOSTILE, number: HOSTILE }).html,
    );

    expect(body).not.toContain("<script>");
    expect(body.split(ESCAPED)).toHaveLength(6);
  });
});

describe("ContractSignedMail", () => {
  const data: ContractSignedMailData = {
    recipient: "owner",
    number: "CON-0001",
    title: "Brand refresh agreement",
    clientName: "Globex",
    signedByName: "Chidi Client",
    signedAt: "2026-12-17T09:30:00.000Z",
    timezone: "Africa/Lagos",
    url: "https://app.lanx.example/contracts/0193f3c2",
  };
  const render = (overrides: Partial<ContractSignedMailData> = {}) =>
    new ContractSignedMail().render({ ...data, ...overrides });

  it("renders the subject, signer, time in the owner's timezone and link", () => {
    const { subject, html } = render();
    const body = String(html);

    expect(subject).toBe("CON-0001 — Brand refresh agreement is signed");
    expect(body).toContain("Chidi Client signed on 17 December 2026 at 10:30 (Africa/Lagos)");
    expect(body).toContain("The signed PDF is attached.");
    expect(body).toContain(`href="${data.url}"`);
    expect(body).toContain("View contract");
  });

  it("points the client at the signed contract's public page", () => {
    const url = "https://app.lanx.example/p/contracts/abc";
    const body = String(render({ recipient: "client", url }).html);

    expect(body).toContain(`href="${url}"`);
    expect(body).toContain("View signed contract");
  });

  it("escapes owner- and client-typed values", () => {
    const body = String(
      render({ title: HOSTILE, clientName: HOSTILE, signedByName: HOSTILE }).html,
    );

    expect(body).not.toContain("<script>");
    expect(body.split(ESCAPED)).toHaveLength(4);
  });
});

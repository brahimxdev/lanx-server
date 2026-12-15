import { describe, expect, it } from "vitest";
import { ProposalAcceptedMail } from "../templates/proposal-accepted.mail.js";
import { ProposalDeclinedMail } from "../templates/proposal-declined.mail.js";
import { ProposalSentMail } from "../templates/proposal-sent.mail.js";

const HOSTILE = `<script>alert("x")</script> & Co`;
const ESCAPED = "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; Co";

describe("ProposalSentMail", () => {
  const data = {
    businessName: "Acme Studio",
    title: "Website redesign",
    number: "PRO-0001",
    total: "$1,200.00",
    validUntil: "31 January 2027",
    url: "https://app.lanx.example/p/proposals/abc",
  };

  it("renders the subject, number, total, validity and link", () => {
    const { subject, html } = new ProposalSentMail().render(data);
    const body = String(html);

    expect(subject).toBe("Acme Studio sent you a proposal: Website redesign");
    expect(body).toContain("PRO-0001");
    expect(body).toContain("$1,200.00");
    expect(body).toContain("Valid until 31 January 2027.");
    expect(body).toContain(`href="${data.url}"`);
  });

  it("leaves out the validity when there is none", () => {
    expect(String(new ProposalSentMail().render({ ...data, validUntil: null }).html)).not.toContain(
      "Valid until",
    );
  });

  it("escapes interpolated values", () => {
    const body = String(
      new ProposalSentMail().render({ ...data, businessName: HOSTILE, title: HOSTILE }).html,
    );

    expect(body).not.toContain("<script>");
    expect(body).toContain(ESCAPED);
  });
});

describe("ProposalAcceptedMail", () => {
  const data = {
    clientName: "Globex",
    title: "Website redesign",
    number: "PRO-0001",
    acceptedByName: "Hank Scorpio",
    acceptedAt: "15 December 2026 at 10:00 (Europe/London)",
    total: "$1,200.00",
    url: "https://app.lanx.example/proposals/0193f3c2",
  };

  it("renders who accepted, when, the total, the contract note and the link", () => {
    const { subject, html } = new ProposalAcceptedMail().render(data);
    const body = String(html);

    expect(subject).toBe("Globex accepted PRO-0001 — Website redesign");
    expect(body).toContain("Hank Scorpio");
    expect(body).toContain(data.acceptedAt);
    expect(body).toContain("$1,200.00");
    expect(body).toContain("contract draft");
    expect(body).toContain(`href="${data.url}"`);
  });

  it("escapes interpolated values", () => {
    const body = String(
      new ProposalAcceptedMail().render({ ...data, clientName: HOSTILE, acceptedByName: HOSTILE })
        .html,
    );

    expect(body).not.toContain("<script>");
    expect(body).toContain(ESCAPED);
  });
});

describe("ProposalDeclinedMail", () => {
  const data = {
    clientName: "Globex",
    title: "Website redesign",
    number: "PRO-0001",
    reason: "Over budget",
    url: "https://app.lanx.example/proposals/0193f3c2",
  };

  it("renders the client, number, title, reason and link", () => {
    const { subject, html } = new ProposalDeclinedMail().render(data);
    const body = String(html);

    expect(subject).toBe("Globex declined PRO-0001 — Website redesign");
    expect(body).toContain("Over budget");
    expect(body).toContain(`href="${data.url}"`);
  });

  it("leaves out the reason when none was given", () => {
    expect(String(new ProposalDeclinedMail().render({ ...data, reason: null }).html)).not.toContain(
      "reason",
    );
  });

  it("escapes interpolated values", () => {
    const body = String(new ProposalDeclinedMail().render({ ...data, reason: HOSTILE }).html);

    expect(body).not.toContain("<script>");
    expect(body).toContain(ESCAPED);
  });
});

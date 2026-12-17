import { describe, expect, it } from "vitest";
import { type ContractPdfView, renderContractPdf } from "../templates/contract.pdf.js";

const HASH = "9f2c".padEnd(64, "0");

const address = {
  line1: "1 Marina Road",
  line2: null,
  city: "Lagos",
  region: null,
  postalCode: "101001",
  country: "NG",
};

const buildView = (overrides: Partial<ContractPdfView> = {}): ContractPdfView => ({
  number: "CON-0003",
  revision: 2,
  title: "Brand refresh",
  scope: "Logo and guidelines.",
  terms: "Net 14.",
  currency: "USD",
  taxRateBps: 750,
  totalAmount: 190000,
  milestones: [
    {
      position: 0,
      title: "Deposit",
      description: null,
      amount: 50000,
      dueOn: "2027-01-05",
      invoiceTrigger: "on_due_date",
    },
    {
      position: 1,
      title: "Delivery",
      description: "Final files",
      amount: 140000,
      dueOn: null,
      invoiceTrigger: "on_completion",
    },
  ],
  contentHash: HASH,
  client: {
    displayName: "Chidi Okafor",
    companyName: "Okafor Ltd",
    firstName: "Chidi",
    lastName: "Okafor",
    email: "chidi@example.com",
    phone: null,
    address,
    taxId: null,
  },
  sender: {
    businessName: "Ada Studio",
    legalName: null,
    email: "ada@example.com",
    taxId: "TX-1",
    address,
    logoUrl: "https://assets.example.test/logo.webp",
    logoFileId: null,
  },
  logoDataUri: null,
  signatures: [
    {
      party: "owner",
      name: "Ada Obi",
      email: "ada@example.com",
      signedAt: new Date("2026-12-10T09:00:00.000Z"),
      ip: "203.0.113.7",
      userAgent: "Mozilla/5.0 Owner",
      consentVersion: "2026-12-v1",
    },
    {
      party: "client",
      name: "Chidi Okafor",
      email: "chidi@example.com",
      signedAt: new Date("2026-12-11T15:30:00.000Z"),
      ip: "198.51.100.4",
      userAgent: "Mozilla/5.0 Client",
      consentVersion: "2026-12-v1",
    },
  ],
  timeZone: "Africa/Lagos",
  ...overrides,
});

const render = (overrides: Partial<ContractPdfView> = {}) =>
  String(renderContractPdf(buildView(overrides)));

const auditPage = (out: string) => out.slice(out.indexOf('class="audit"'));

describe("renderContractPdf", () => {
  it("puts both signatures' evidence and the content hash on the audit page", () => {
    const audit = auditPage(render());

    for (const value of [
      "Ada Obi",
      "ada@example.com",
      "2026-12-10T09:00:00.000Z",
      "10 December 2026 at 10:00 (Africa/Lagos)",
      "203.0.113.7",
      "Mozilla/5.0 Owner",
      "Chidi Okafor",
      "chidi@example.com",
      "2026-12-11T15:30:00.000Z",
      "11 December 2026 at 16:30 (Africa/Lagos)",
      "198.51.100.4",
      "Mozilla/5.0 Client",
      "2026-12-v1",
      HASH,
      "CON-0003",
    ]) {
      expect(audit).toContain(value);
    }
  });

  it("puts the audit trail on its own page after the contract", () => {
    const out = render();

    expect(out).toMatch(/\.audit \{\s*page-break-before: always;\s*\}/);
    expect(out.indexOf("Payment schedule")).toBeLessThan(out.indexOf('class="audit"'));
  });

  it("says when an IP or user agent wasn't recorded", () => {
    const [owner, client] = buildView().signatures;
    if (!owner || !client) throw new Error("fixture");

    const audit = auditPage(
      render({ signatures: [owner, { ...client, ip: null, userAgent: null }] }),
    );

    expect(audit.match(/Not recorded/g)).toHaveLength(2);
  });

  it("formats the schedule with the contract's currency, tax and totals", () => {
    const out = render();

    expect(out).toContain("$500.00");
    expect(out).toContain("$1,400.00");
    expect(out).toContain("$1,900.00");
    expect(out).toContain("Tax (7.50%)");
    expect(out).toContain("$142.50");
    expect(out).toContain("$2,042.50");
    expect(out).toContain("5 January 2027");
  });

  it("escapes owner-typed text in the title, scope, terms and milestones", () => {
    const out = render({
      title: "<script>alert(1)</script>",
      scope: '<img src="x" onerror="alert(1)">',
      terms: "Fish & chips",
      milestones: [
        {
          position: 0,
          title: "<b>bold</b>",
          description: null,
          amount: 100,
          dueOn: null,
          invoiceTrigger: "on_completion",
        },
      ],
    });

    expect(out).not.toContain("<script>");
    expect(out).not.toContain("<b>bold</b>");
    expect(out).not.toContain('<img src="x"');
    expect(out).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(out).toContain("Fish &amp; chips");
  });

  it("has no http or https URL, with or without a logo", () => {
    const withLogo = render({ logoDataUri: "data:image/png;base64,iVBORw0KGgo=" });

    for (const out of [render(), withLogo]) {
      expect(out).not.toMatch(/https?:\/\//);
    }
  });

  it("inlines the logo as a data URI, and leaves it out when there's none", () => {
    expect(render({ logoDataUri: "data:image/png;base64,iVBORw0KGgo=" })).toContain(
      'src="data:image/png;base64,iVBORw0KGgo="',
    );
    expect(render()).not.toContain("<img");
  });

  it("leaves out empty scope and terms sections", () => {
    const out = render({ scope: null, terms: null });

    expect(out).not.toContain("<h2>Scope</h2>");
    expect(out).not.toContain("<h2>Terms</h2>");
  });
});

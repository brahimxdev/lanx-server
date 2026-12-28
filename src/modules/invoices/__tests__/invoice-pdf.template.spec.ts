import { describe, expect, it } from "vitest";
import { formatDateOn } from "@/core/mail/index.js";
import { type InvoicePdfView, renderInvoicePdf } from "../templates/invoice.pdf.js";

const LOGO = "data:image/png;base64,iVBORw0KGgo=";

const address = {
  line1: "1 Marina Road",
  line2: null,
  city: "Lagos",
  region: null,
  postalCode: "101001",
  country: "NG",
};

const buildView = (overrides: Partial<InvoicePdfView> = {}): InvoicePdfView => ({
  number: "INV-0003",
  issuedOn: "2027-01-04",
  dueOn: "2027-01-18",
  currency: "USD",
  lines: [
    { description: "Discovery workshop", quantity: 1, unitAmount: 150000, amount: 150000 },
    { description: "Logo concepts", quantity: 2.5, unitAmount: 20000, amount: 50000 },
  ],
  subtotal: 200000,
  discount: 10000,
  taxRateBps: 750,
  tax: 14250,
  total: 204250,
  notes: "Thank you!",
  client: {
    displayName: "Chidi Okafor",
    companyName: "Okafor Ltd",
    firstName: "Chidi",
    lastName: "Okafor",
    email: "chidi@example.com",
    phone: null,
    address,
    taxId: "CL-9",
  },
  sender: {
    businessName: "Ada Studio",
    legalName: "Ada Studio Limited",
    email: "ada@example.com",
    taxId: "TX-1",
    address,
    logoUrl: "https://assets.example.test/logo.webp",
    logoFileId: null,
  },
  logoDataUri: null,
  ...overrides,
});

const render = (overrides: Partial<InvoicePdfView> = {}) =>
  String(renderInvoicePdf(buildView(overrides)));

describe("renderInvoicePdf", () => {
  it("has the number, dates, both parties, every line, the totals and the notes", () => {
    const out = render();

    for (const value of [
      "INV-0003",
      formatDateOn("2027-01-04"),
      formatDateOn("2027-01-18"),
      "Ada Studio",
      "Ada Studio Limited",
      "ada@example.com",
      "TX-1",
      "Chidi Okafor",
      "Okafor Ltd",
      "chidi@example.com",
      "CL-9",
      "Discovery workshop",
      "$1,500.00",
      "Logo concepts",
      "2.5",
      "$200.00",
      "$500.00",
      "$2,000.00",
      "-$100.00",
      "Tax (7.50%)",
      "$142.50",
      "$2,042.50",
      "Thank you!",
    ]) {
      expect(out).toContain(value);
    }
  });

  it("leaves out an empty discount, tax and notes", () => {
    const out = render({ discount: 0, taxRateBps: 0, tax: 0, total: 200000, notes: null });

    expect(out).not.toContain("Discount");
    expect(out).not.toContain("Tax (");
    expect(out).not.toContain("<h2>Notes</h2>");
  });

  it("escapes owner-typed text", () => {
    const out = render({
      notes: "<script>alert(1)</script>",
      lines: [{ description: "<b>Fish & chips</b>", quantity: 1, unitAmount: 1, amount: 1 }],
    });

    expect(out).not.toContain("<script>");
    expect(out).not.toContain("<b>Fish");
    expect(out).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(out).toContain("&lt;b&gt;Fish &amp; chips&lt;/b&gt;");
  });

  it("has no http or https URL, with or without a logo", () => {
    for (const out of [render(), render({ logoDataUri: LOGO })]) {
      expect(out).not.toMatch(/https?:\/\//);
    }
  });

  it("inlines the logo as a data URI, and leaves it out when there's none", () => {
    expect(render({ logoDataUri: LOGO })).toContain(`src="${LOGO}"`);
    expect(render()).not.toContain("<img");
  });
});

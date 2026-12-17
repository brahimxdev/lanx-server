import { describe, expect, it } from "vitest";
import { canonicalJson, type ContractContent, contentHashOf } from "../domain/content-hash.js";

const content = (): ContractContent => ({
  number: "CON-0001",
  revision: 1,
  title: "Brand refresh agreement",
  scope: "Logo and palette.",
  terms: null,
  currency: "USD",
  billingType: "fixed",
  totalAmount: 190000,
  taxRateBps: 750,
  milestones: [
    {
      position: 0,
      title: "Full payment",
      description: null,
      amount: 190000,
      dueOn: null,
      invoiceTrigger: "on_completion",
    },
  ],
  client: {
    displayName: "Acme Ltd",
    companyName: "Acme Ltd",
    firstName: "Ada",
    lastName: "Obi",
    email: "ada@acme.example",
    phone: null,
    address: {
      line1: "12 Marina Road",
      line2: null,
      city: "Lagos",
      region: "Lagos",
      postalCode: "101001",
      country: "NG",
    },
    taxId: null,
  },
  sender: {
    businessName: "Studio Nine",
    legalName: null,
    email: "owner@studio.example",
    taxId: null,
    address: {
      line1: null,
      line2: null,
      city: null,
      region: null,
      postalCode: null,
      country: "NG",
    },
  },
  consentVersion: "2026-12-v1",
});

describe("canonicalJson", () => {
  it("sorts keys at every depth and keeps array order", () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: null } })).toBe(
      '{"a":{"c":null,"d":[3,{"y":2,"z":1}]},"b":1}',
    );
  });

  it("is the same for the same content in any key order", () => {
    expect(canonicalJson({ x: "1", y: [1, 2] })).toBe(canonicalJson({ y: [1, 2], x: "1" }));
    expect(canonicalJson([1, 2])).not.toBe(canonicalJson([2, 1]));
  });

  it("drops undefined members like JSON", () => {
    expect(canonicalJson({ a: undefined, b: "é" })).toBe('{"b":"é"}');
  });
});

describe("contentHashOf", () => {
  it("is 64 lowercase hex chars and pinned for a known content", () => {
    expect(contentHashOf(content())).toBe(
      "bcddcc0b9b876077e77f4a8ecd944e7d3dae24925c9c76fb5b15e24b6aab9211",
    );
  });

  it("doesn't depend on key order", () => {
    const reversed = Object.fromEntries(Object.entries(content()).reverse()) as ContractContent;
    expect(contentHashOf(reversed)).toBe(contentHashOf(content()));
  });

  it.each<[string, (c: ContractContent) => void]>([
    ["number", (c) => (c.number = "CON-0002")],
    ["revision", (c) => (c.revision = 2)],
    ["title", (c) => (c.title = "Other")],
    ["scope", (c) => (c.scope = null)],
    ["terms", (c) => (c.terms = "Net 30")],
    ["currency", (c) => (c.currency = "EUR")],
    ["billingType", (c) => (c.billingType = "milestone")],
    ["totalAmount", (c) => (c.totalAmount = 190001)],
    ["taxRateBps", (c) => (c.taxRateBps = 0)],
    ["milestone amount", (c) => (c.milestones[0]!.amount = 1)],
    ["client email", (c) => (c.client.email = "x@acme.example")],
    ["sender address", (c) => (c.sender.address.city = "Abuja")],
    ["consentVersion", (c) => (c.consentVersion = "2027-01-v2")],
  ])("changes when %s changes", (_field, mutate) => {
    const changed = content();
    mutate(changed);
    expect(contentHashOf(changed)).not.toBe(contentHashOf(content()));
  });

  it("ignores the sender's logoFileId and logoUrl", () => {
    const withLogo = content();
    withLogo.sender = {
      ...withLogo.sender,
      logoFileId: "0193b3f4-0000-7000-8000-000000000000",
      logoUrl: "https://cdn.example/logo.png",
    } as ContractContent["sender"];
    expect(contentHashOf(withLogo)).toBe(contentHashOf(content()));
  });
});

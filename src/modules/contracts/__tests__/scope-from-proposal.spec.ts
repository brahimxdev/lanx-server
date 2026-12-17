import { describe, expect, it } from "vitest";
import { formatMoney } from "@/core/money/index.js";
import { scopeFromProposal, type ScopeSource } from "../domain/scope-from-proposal.js";

const source = (overrides: Partial<ScopeSource> = {}): ScopeSource => ({
  summary: "A new logo, palette and type system.",
  lineItems: [
    { description: "Discovery workshop", quantity: "1.000", unitAmount: 150000, amount: 150000 },
    { description: "Logo concepts", quantity: "2.500", unitAmount: 20000, amount: 50000 },
  ],
  discount: 10000,
  agreedAmount: 190000,
  currency: "USD",
  ...overrides,
});

describe("scopeFromProposal", () => {
  it("lists the summary, deliverables, discount and agreed amount", () => {
    expect(scopeFromProposal(source())).toBe(
      [
        "A new logo, palette and type system.",
        "",
        "Deliverables:",
        "- Discovery workshop — 1 × $1,500.00 = $1,500.00",
        "- Logo concepts — 2.5 × $200.00 = $500.00",
        "Discount: −$100.00",
        "Agreed amount (before tax): $1,900.00",
      ].join("\n"),
    );
  });

  it.each([null, "  "])("starts at Deliverables when the summary is %o", (summary) => {
    expect(scopeFromProposal(source({ summary })).startsWith("Deliverables:\n")).toBe(true);
  });

  it("leaves out the discount line when there's no discount", () => {
    const scope = scopeFromProposal(source({ discount: 0, agreedAmount: 200000 }));
    expect(scope).not.toContain("Discount");
    expect(scope.endsWith("Agreed amount (before tax): $2,000.00")).toBe(true);
  });

  it.each([
    ["12.500", "12.5"],
    ["10.000", "10"],
    ["0.125", "0.125"],
    ["3", "3"],
  ])("writes quantity %s as %s", (quantity, shown) => {
    const scope = scopeFromProposal(
      source({ lineItems: [{ description: "Hours", quantity, unitAmount: 100, amount: 100 }] }),
    );
    expect(scope).toContain(`- Hours — ${shown} × `);
  });

  it.each([
    ["JPY", 1500, "1,500"],
    ["KWD", 1500, "1.500"],
  ] as const)("formats %s with its minor units", (currency, amount, digits) => {
    const scope = scopeFromProposal(
      source({
        currency,
        discount: 0,
        agreedAmount: amount,
        lineItems: [{ description: "Work", quantity: "1.000", unitAmount: amount, amount }],
      }),
    );
    const money = formatMoney(amount, currency);
    expect(money).toContain(digits);
    expect(scope).toContain(`- Work — 1 × ${money} = ${money}`);
    expect(scope).toContain(`Agreed amount (before tax): ${money}`);
  });

  it("fits 120000 chars at the proposal limits", () => {
    const scope = scopeFromProposal(
      source({
        summary: "s".repeat(10000),
        lineItems: Array.from({ length: 100 }, () => ({
          description: "d".repeat(1000),
          quantity: "999999999.999",
          unitAmount: 999_999_999_999,
          amount: 999_999_999_999_999,
        })),
        discount: 999_999_999_999_999,
        agreedAmount: 999_999_999_999_999,
      }),
    );
    expect(scope.length).toBeLessThanOrEqual(120000);
  });
});

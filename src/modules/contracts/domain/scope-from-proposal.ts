import { formatMoney } from "@/core/money/index.js";
import type { CurrencyCode } from "@/core/reference/currencies.js";

export interface ScopeSource {
  summary: string | null;
  lineItems: readonly {
    description: string;
    quantity: string;
    unitAmount: number;
    amount: number;
  }[];
  discount: number;
  agreedAmount: number;
  currency: CurrencyCode;
}

const trimQuantity = (quantity: string): string =>
  quantity.includes(".") ? quantity.replace(/\.?0+$/, "") : quantity;

export const scopeFromProposal = ({
  summary,
  lineItems,
  discount,
  agreedAmount,
  currency,
}: ScopeSource): string => {
  const money = (amount: number) => formatMoney(amount, currency);
  const lines: string[] = [];
  if (summary !== null && summary.trim() !== "") lines.push(summary, "");
  lines.push("Deliverables:");
  for (const item of lineItems) {
    lines.push(
      `- ${item.description} — ${trimQuantity(item.quantity)} × ${money(item.unitAmount)} = ${money(item.amount)}`,
    );
  }
  if (discount !== 0) lines.push(`Discount: −${money(discount)}`);
  lines.push(`Agreed amount (before tax): ${money(agreedAmount)}`);
  return lines.join("\n");
};

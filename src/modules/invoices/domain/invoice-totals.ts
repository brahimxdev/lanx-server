import { applyRateBps, lineAmount, sumMinor } from "@/core/money/index.js";

export interface LineInput {
  quantity: number | string;
  unitAmount: number;
}

export interface TotalsInput {
  lineAmounts: readonly number[];
  discount: number;
  taxRateBps: number;
}

export interface InvoiceTotals {
  subtotal: number;
  taxable: number;
  tax: number;
  total: number;
}

export const computeLines = (lines: readonly LineInput[]): number[] =>
  lines.map((line) => lineAmount(line.unitAmount, line.quantity));

export const computeTotals = ({
  lineAmounts,
  discount,
  taxRateBps,
}: TotalsInput): InvoiceTotals => {
  const subtotal = sumMinor(lineAmounts);
  const taxable = sumMinor([subtotal, -discount]);
  const tax = applyRateBps(taxable, taxRateBps);
  return { subtotal, taxable, tax, total: sumMinor([taxable, tax]) };
};

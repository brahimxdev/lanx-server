import { describe, expect, it } from "vitest";
import {
  INVOICE_PROBLEMS,
  problemsOf,
  type SendabilityInput,
} from "../domain/invoice-sendability.js";

const sendable = (overrides: Partial<SendabilityInput> = {}): SendabilityInput => ({
  lines: [{}],
  total: 56975,
  dueOn: "2027-01-14",
  today: "2027-01-01",
  ...overrides,
});

describe("problemsOf", () => {
  it("is empty for a sendable invoice, with or without a due date", () => {
    expect(problemsOf(sendable())).toEqual([]);
    expect(problemsOf(sendable({ dueOn: null }))).toEqual([]);
  });

  it.each<[string, Partial<SendabilityInput>]>([
    ["no_line_items", { lines: [] }],
    ["zero_total", { total: 0 }],
    ["due_on_past", { dueOn: "2026-12-31" }],
  ])("reports %s on its own", (code, overrides) => {
    expect(problemsOf(sendable(overrides))).toEqual([code]);
  });

  it("reports every problem in the TRD order", () => {
    expect(problemsOf(sendable({ lines: [], total: 0, dueOn: "2026-12-31" }))).toEqual(
      INVOICE_PROBLEMS,
    );
    expect(INVOICE_PROBLEMS).toEqual(["no_line_items", "zero_total", "due_on_past"]);
  });

  it("accepts an invoice due today", () => {
    expect(problemsOf(sendable({ dueOn: "2027-01-01" }))).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import { ProjectsErrors } from "@/modules/projects/projects.errors.js";
import {
  type AutoInvoiceCandidate,
  isPermanentDraftFailure,
  shouldAutoInvoice,
} from "../domain/auto-invoice.js";

const candidate = (
  milestone: Partial<AutoInvoiceCandidate["milestone"]> = {},
  rest: Partial<Omit<AutoInvoiceCandidate, "milestone">> = {},
): AutoInvoiceCandidate => ({
  project: { status: "active" },
  milestone: {
    status: "completed",
    invoiceTrigger: "on_completion",
    invoiceId: null,
    autoInvoiceHandledAt: null,
    dueOn: null,
    ...milestone,
  },
  trigger: "on_completion",
  today: null,
  ...rest,
});

const due = (dueOn: string | null, milestone: Partial<AutoInvoiceCandidate["milestone"]> = {}) =>
  candidate(
    { status: "pending", invoiceTrigger: "on_due_date", dueOn, ...milestone },
    { trigger: "on_due_date", today: "2027-04-01" },
  );

describe("shouldAutoInvoice", () => {
  it.each(["active", "completed"] as const)("accepts a completed one, project %s", (status) => {
    expect(shouldAutoInvoice(candidate({}, { project: { status } }))).toBe(true);
  });

  it.each([
    ["pending", candidate({ status: "pending" })],
    ["invoiced", candidate({ invoiceId: "invoice" })],
    ["handled", candidate({ autoInvoiceHandledAt: new Date(0) })],
    ["on another trigger", candidate({ invoiceTrigger: "on_due_date" })],
    ["in an archived project", candidate({}, { project: { status: "archived" } })],
  ])("rejects a milestone that is %s, on completion", (_label, input) => {
    expect(shouldAutoInvoice(input)).toBe(false);
  });

  it.each([
    ["2027-03-31", true],
    ["2027-04-01", true],
    ["2027-04-02", false],
    [null, false],
  ])("due on %s, with today 2027-04-01: %s", (dueOn, expected) => {
    expect(shouldAutoInvoice(due(dueOn))).toBe(expected);
    expect(shouldAutoInvoice(due(dueOn, { status: "completed" }))).toBe(expected);
  });

  it.each([
    ["invoiced", due("2027-04-01", { invoiceId: "invoice" })],
    ["handled", due("2027-04-01", { autoInvoiceHandledAt: new Date(0) })],
    ["on another trigger", due("2027-04-01", { invoiceTrigger: "on_completion" })],
    ["in an archived project", { ...due("2027-04-01"), project: { status: "archived" as const } }],
    ["checked without today's date", { ...due("2027-04-01"), today: null }],
  ])("rejects a milestone that is %s, on its due date", (_label, input) => {
    expect(shouldAutoInvoice(input)).toBe(false);
  });
});

describe("isPermanentDraftFailure", () => {
  it.each([
    ["VALIDATION_FAILED", new AppException(PlatformErrors.VALIDATION_FAILED), true],
    [
      "PROJECT_MILESTONE_INVOICED",
      new AppException(ProjectsErrors.PROJECT_MILESTONE_INVOICED),
      false,
    ],
    ["an unknown error", new Error("Connection reset"), false],
  ])("%s: %s", (_label, err, expected) => {
    expect(isPermanentDraftFailure(err)).toBe(expected);
  });
});

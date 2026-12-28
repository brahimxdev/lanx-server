import { describe, expect, it } from "vitest";
import {
  progressOf,
  toMilestoneResponse,
  toProjectListItem,
  toProjectListResponse,
  toProjectResponse,
} from "../projects.mapper.js";
import type { MilestoneRow, ProjectRow } from "../projects.tables.js";

const AT = new Date("2027-01-04T10:00:00.000Z");
const CREATED = new Date("2026-12-28T09:00:00.000Z");

const project = (overrides: Partial<ProjectRow> = {}): ProjectRow => ({
  id: "project-1",
  ownerId: "owner-1",
  clientId: "client-1",
  contractId: null,
  title: "Shop redesign",
  description: null,
  currency: "USD",
  billingType: "milestone",
  totalAmount: 190000,
  taxRateBps: 750,
  status: "active",
  completedAt: null,
  archivedAt: null,
  createdAt: CREATED,
  updatedAt: CREATED,
  ...overrides,
});

const milestone = (overrides: Partial<MilestoneRow> = {}): MilestoneRow => ({
  id: "milestone-1",
  ownerId: "owner-1",
  projectId: "project-1",
  position: 0,
  title: "Deposit",
  description: null,
  amount: 50000,
  dueOn: "2027-01-05",
  invoiceTrigger: "on_due_date",
  status: "pending",
  completedAt: null,
  invoiceId: null,
  autoInvoiceHandledAt: null,
  createdAt: CREATED,
  updatedAt: CREATED,
  ...overrides,
});

const completed = (overrides: Partial<MilestoneRow> = {}) =>
  milestone({ status: "completed", completedAt: AT, ...overrides });

describe("progressOf", () => {
  it.each([
    ["none completed", [milestone(), milestone({ amount: 140000 })], 0, 0],
    ["some completed", [completed(), milestone({ amount: 140000 })], 1, 50000],
    ["all completed", [completed(), completed({ amount: 140000 })], 2, 190000],
  ])("with %s", (_label, milestones, completedMilestones, completedAmount) => {
    expect(progressOf(milestones)).toEqual({
      completedMilestones,
      totalMilestones: 2,
      completedAmount,
    });
  });
});

describe("toMilestoneResponse", () => {
  it("returns ISO dates and no internal columns", () => {
    expect(toMilestoneResponse(completed())).toEqual({
      id: "milestone-1",
      projectId: "project-1",
      position: 0,
      title: "Deposit",
      description: null,
      amount: 50000,
      dueOn: "2027-01-05",
      invoiceTrigger: "on_due_date",
      status: "completed",
      completedAt: "2027-01-04T10:00:00.000Z",
      invoiceId: null,
    });
  });

  it("returns the invoice's id, and not when it was handled", () => {
    const response = toMilestoneResponse(
      milestone({ invoiceId: "invoice-1", autoInvoiceHandledAt: AT }),
    );

    expect(response.invoiceId).toBe("invoice-1");
    expect(response).not.toHaveProperty("autoInvoiceHandledAt");
  });
});

describe("toProjectResponse", () => {
  it("lists milestones in position order whatever the row order", () => {
    const first = milestone();
    const second = milestone({ id: "milestone-2", position: 1 });

    const { schedule } = toProjectResponse({ project: project(), milestones: [second, first] });

    expect(schedule.milestones.map(({ id }) => id)).toEqual(["milestone-1", "milestone-2"]);
  });

  it("returns ISO dates and progress, without ownerId", () => {
    const row = project({ status: "archived", completedAt: AT, archivedAt: AT });

    expect(toProjectResponse({ project: row, milestones: [completed()] })).toEqual({
      id: "project-1",
      status: "archived",
      clientId: "client-1",
      contractId: null,
      title: "Shop redesign",
      description: null,
      currency: "USD",
      taxRateBps: 750,
      schedule: {
        billingType: "milestone",
        totalAmount: 190000,
        milestones: [toMilestoneResponse(completed())],
      },
      progress: { completedMilestones: 1, totalMilestones: 1, completedAmount: 50000 },
      completedAt: "2027-01-04T10:00:00.000Z",
      archivedAt: "2027-01-04T10:00:00.000Z",
      createdAt: "2026-12-28T09:00:00.000Z",
      updatedAt: "2026-12-28T09:00:00.000Z",
    });
  });
});

describe("toProjectListItem", () => {
  const progress = { completedMilestones: 1, totalMilestones: 2, completedAmount: 50000 };

  it("returns the client name, progress and ISO dates, without private or internal columns", () => {
    const row = project({
      status: "archived",
      contractId: "contract-1",
      description: "Private",
      completedAt: AT,
      archivedAt: AT,
    });

    expect(toProjectListItem({ ...row, clientName: "Acme Ltd", progress })).toEqual({
      id: "project-1",
      status: "archived",
      clientId: "client-1",
      clientName: "Acme Ltd",
      contractId: "contract-1",
      title: "Shop redesign",
      currency: "USD",
      totalAmount: 190000,
      progress,
      completedAt: "2027-01-04T10:00:00.000Z",
      archivedAt: "2027-01-04T10:00:00.000Z",
      createdAt: "2026-12-28T09:00:00.000Z",
      updatedAt: "2026-12-28T09:00:00.000Z",
    });
  });

  it("keeps null dates and the page's cursor", () => {
    const row = { ...project(), clientName: "Acme Ltd", progress };

    const page = toProjectListResponse({ data: [row], nextCursor: "next" });

    expect(page.nextCursor).toBe("next");
    expect(page.data[0]).toMatchObject({ completedAt: null, archivedAt: null, contractId: null });
  });
});

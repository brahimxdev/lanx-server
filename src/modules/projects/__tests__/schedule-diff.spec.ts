import { describe, expect, it } from "vitest";
import { AppException } from "@/core/errors/index.js";
import { diffSchedule, type ScheduleMilestoneInput } from "../domain/schedule-diff.js";
import type { MilestoneRow } from "../projects.tables.js";

const AT = new Date("2027-01-04T10:00:00.000Z");

const row = (
  id: string,
  position: number,
  overrides: Partial<MilestoneRow> = {},
): MilestoneRow => ({
  id,
  ownerId: "owner-1",
  projectId: "project-1",
  position,
  title: `Milestone ${id}`,
  description: null,
  amount: 100,
  dueOn: "2027-01-05",
  invoiceTrigger: "on_due_date",
  status: "pending",
  completedAt: null,
  invoiceId: null,
  autoInvoiceHandledAt: null,
  createdAt: AT,
  updatedAt: AT,
  ...overrides,
});

const completed = (id: string, position: number, overrides: Partial<MilestoneRow> = {}) =>
  row(id, position, { status: "completed", completedAt: AT, ...overrides });

const inputOf = (
  { id, title, description, amount, dueOn, invoiceTrigger }: MilestoneRow,
  overrides: Partial<ScheduleMilestoneInput> = {},
): ScheduleMilestoneInput => ({
  id,
  title,
  description,
  amount,
  dueOn,
  invoiceTrigger,
  ...overrides,
});

const added: ScheduleMilestoneInput = { title: "New", amount: 5, invoiceTrigger: "on_completion" };

const errorOf = (run: () => unknown): AppException => {
  try {
    run();
  } catch (err) {
    if (err instanceof AppException) return err;
    throw err;
  }
  throw new Error("expected an AppException");
};

const a = row("a", 0);
const b = row("b", 1);
const c = row("c", 2);

describe("diffSchedule", () => {
  it("finds nothing to do when the schedule is unchanged", () => {
    expect(diffSchedule([a, b], [inputOf(a), inputOf(b)])).toEqual({
      remove: [],
      update: [],
      insert: [],
      repositions: false,
    });
  });

  it("updates only the changed rows when nothing moves", () => {
    const diff = diffSchedule([a, b], [inputOf(a), inputOf(b, { amount: 250 })]);

    expect(diff).toMatchObject({ remove: [], insert: [], repositions: false });
    expect(diff.update).toEqual([
      {
        id: "b",
        position: 1,
        title: "Milestone b",
        description: null,
        amount: 250,
        dueOn: "2027-01-05",
        invoiceTrigger: "on_due_date",
      },
    ]);
  });

  it("inserts entries without an id at their array position", () => {
    expect(diffSchedule([a], [inputOf(a), added])).toEqual({
      remove: [],
      update: [],
      insert: [
        {
          position: 1,
          title: "New",
          description: null,
          amount: 5,
          dueOn: null,
          invoiceTrigger: "on_completion",
        },
      ],
      repositions: false,
    });
  });

  it("removes rows that are left out", () => {
    expect(diffSchedule([a, b], [inputOf(a)])).toEqual({
      remove: ["b"],
      update: [],
      insert: [],
      repositions: false,
    });
  });

  it("writes back every kept row when any of them moves, even the ones in place", () => {
    const diff = diffSchedule([a, b, c], [inputOf(a), inputOf(c), inputOf(b)]);

    expect(diff.repositions).toBe(true);
    expect(diff.update.map(({ id, position }) => [id, position])).toEqual([
      ["a", 0],
      ["b", 2],
      ["c", 1],
    ]);
  });

  it("repositions the rows after a removal or an insertion in the middle", () => {
    expect(diffSchedule([a, b], [inputOf(b)])).toMatchObject({ remove: ["a"], repositions: true });
    expect(diffSchedule([a, b], [inputOf(a), added, inputOf(b)]).repositions).toBe(true);
  });

  it.each([null, "", undefined])("treats a %j description as null", (description) => {
    expect(diffSchedule([completed("a", 0)], [inputOf(a, { description })]).update).toEqual([]);
  });

  it("treats a missing dueOn as null", () => {
    const undated = completed("a", 0, { dueOn: null, invoiceTrigger: "on_completion" });

    expect(diffSchedule([undated], [inputOf(undated, { dueOn: undefined })]).update).toEqual([]);
  });

  describe("completed milestones", () => {
    const done = completed("a", 0);

    it("may stay as they are or move", () => {
      expect(diffSchedule([done, b], [inputOf(done), inputOf(b)]).repositions).toBe(false);
      expect(diffSchedule([done, b], [inputOf(b), inputOf(done)]).repositions).toBe(true);
    });

    it.each<[string, Partial<ScheduleMilestoneInput>]>([
      ["title", { title: "Other" }],
      ["description", { description: "Other" }],
      ["amount", { amount: 101 }],
      ["dueOn", { dueOn: "2027-01-06" }],
      ["invoiceTrigger", { invoiceTrigger: "on_completion" }],
      ["id, by leaving it out", { id: undefined }],
    ])("can't change %s", (_field, change) => {
      expect(
        errorOf(() => diffSchedule([done, b], [inputOf(done, change), inputOf(b)])),
      ).toMatchObject({ code: "PROJECT_MILESTONE_LOCKED" });
    });

    it("can't be left out", () => {
      expect(errorOf(() => diffSchedule([done, b], [inputOf(b)]))).toMatchObject({
        code: "PROJECT_MILESTONE_LOCKED",
      });
    });
  });

  describe("invoiced milestones", () => {
    const billed = row("a", 0, { invoiceId: "invoice-1", autoInvoiceHandledAt: AT });

    it("may stay as they are or move", () => {
      expect(diffSchedule([billed, b], [inputOf(billed), inputOf(b)]).update).toEqual([]);
      const moved = diffSchedule([billed, b], [inputOf(b), inputOf(billed)]);
      expect(moved.repositions).toBe(true);
      for (const update of moved.update) expect(update).not.toHaveProperty("autoInvoiceHandledAt");
    });

    it.each<[string, Partial<ScheduleMilestoneInput>]>([
      ["title", { title: "Other" }],
      ["description", { description: "Other" }],
      ["amount", { amount: 101 }],
      ["dueOn", { dueOn: "2027-01-06" }],
      ["invoiceTrigger", { invoiceTrigger: "on_completion" }],
      ["id, by leaving it out", { id: undefined }],
    ])("can't change %s", (_field, change) => {
      expect(
        errorOf(() => diffSchedule([billed, b], [inputOf(billed, change), inputOf(b)])),
      ).toMatchObject({ code: "PROJECT_MILESTONE_INVOICED" });
    });

    it("can't be left out", () => {
      expect(errorOf(() => diffSchedule([billed, b], [inputOf(b)]))).toMatchObject({
        code: "PROJECT_MILESTONE_INVOICED",
      });
    });

    it("are checked before completed ones, on the same row or another", () => {
      const both = completed("a", 0, { invoiceId: "invoice-1" });
      const done = completed("d", 0);
      const later = row("e", 1, { invoiceId: "invoice-1" });

      for (const current of [[both], [done, later]]) {
        const changed = current.map((item) => inputOf(item, { amount: 999 }));
        expect(errorOf(() => diffSchedule(current, changed))).toMatchObject({
          code: "PROJECT_MILESTONE_INVOICED",
        });
      }
    });
  });

  it.each<[string, Partial<ScheduleMilestoneInput>, boolean]>([
    ["title", { title: "Other" }, false],
    ["description", { description: "Other" }, false],
    ["amount", { amount: 101 }, false],
    ["dueOn", { dueOn: "2027-01-06" }, true],
    ["invoiceTrigger", { invoiceTrigger: "on_completion" }, true],
  ])(
    "clears autoInvoiceHandledAt only for a new trigger or due date: %s",
    (_field, change, clears) => {
      const handled = row("a", 0, { autoInvoiceHandledAt: AT });
      const [update] = diffSchedule([handled], [inputOf(handled, change)]).update;

      expect(update).toMatchObject({ id: "a" });
      expect(update && "autoInvoiceHandledAt" in update).toBe(clears);
    },
  );

  it("reports every unknown and repeated id at its path, before the completed check", () => {
    const err = errorOf(() =>
      diffSchedule(
        [completed("a", 0), b],
        [inputOf(b), inputOf(b), added, inputOf(b, { id: "unknown" })],
      ),
    );

    expect(err).toMatchObject({
      code: "VALIDATION_FAILED",
      extensions: {
        errors: [{ path: "schedule.milestones.1.id" }, { path: "schedule.milestones.3.id" }],
      },
    });
  });
});

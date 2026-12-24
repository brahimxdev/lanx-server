import { describe, expect, it } from "vitest";
import { AppException } from "@/core/errors/index.js";
import {
  allowedFrom,
  assertTransition,
  canTransition,
  PROJECT_STATUSES,
  type ProjectAction,
  type ProjectStatus,
  restoreTarget,
  targetOf,
} from "../domain/project-status.js";

const ACTIONS: readonly ProjectAction[] = [
  "edit",
  "delete",
  "complete",
  "reopen",
  "archive",
  "restore",
];

const ALLOWED: ReadonlyArray<[ProjectStatus, ProjectAction, ProjectStatus | null]> = [
  ["active", "edit", "active"],
  ["active", "delete", null],
  ["active", "complete", "completed"],
  ["active", "archive", "archived"],
  ["completed", "reopen", "active"],
  ["completed", "archive", "archived"],
  ["archived", "restore", "active"],
];

const isAllowed = (from: ProjectStatus, action: ProjectAction) =>
  ALLOWED.some(([f, a]) => f === from && a === action);

const DISALLOWED = PROJECT_STATUSES.flatMap((from) =>
  ACTIONS.filter((action) => !isAllowed(from, action)).map((action) => [from, action] as const),
);

describe("project status", () => {
  it.each(ALLOWED)("%s --%s--> %s", (from, action, to) => {
    expect(canTransition(from, action)).toBe(true);
    expect(assertTransition(from, action)).toBe(to);
  });

  it.each(DISALLOWED)("rejects %s --%s--> with 409 PROJECT_INVALID_STATE", (from, action) => {
    expect(canTransition(from, action)).toBe(false);
    let err: unknown;
    try {
      assertTransition(from, action);
    } catch (error) {
      err = error;
    }
    expect(err).toBeInstanceOf(AppException);
    expect(err).toMatchObject({ code: "PROJECT_INVALID_STATE", status: 409 });
  });

  it("covers every status and action pair", () => {
    expect(ALLOWED.length + DISALLOWED.length).toBe(PROJECT_STATUSES.length * ACTIONS.length);
  });

  it("exposes from lists and targets", () => {
    expect(allowedFrom("archive")).toEqual(["active", "completed"]);
    expect(allowedFrom("restore")).toEqual(["archived"]);
    expect(targetOf("complete")).toBe("completed");
    expect(targetOf("delete")).toBeNull();
  });

  it("restores to completed only when the project had been completed", () => {
    expect(restoreTarget(new Date("2027-01-04T10:00:00Z"))).toBe("completed");
    expect(restoreTarget(null)).toBe("active");
  });
});

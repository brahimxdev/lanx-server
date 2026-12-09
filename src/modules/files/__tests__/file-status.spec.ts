import { describe, expect, it } from "vitest";
import { AppException } from "@/core/errors/index.js";
import {
  allowedFrom,
  assertTransition,
  canTransition,
  FILE_STATUSES,
  type FileAction,
  type FileStatus,
} from "../domain/file-status.js";

const ACTIONS: readonly FileAction[] = [
  "complete",
  "expire",
  "reject",
  "mark_ready",
  "claim",
  "delete",
  "purge",
];

const ALLOWED: ReadonlyArray<[FileStatus, FileAction, FileStatus]> = [
  ["pending", "complete", "processing"],
  ["pending", "expire", "expired"],
  ["pending", "reject", "rejected"],
  ["processing", "reject", "rejected"],
  ["processing", "mark_ready", "ready"],
  ["ready", "claim", "ready"],
  ["ready", "delete", "deleted"],
  ["deleted", "purge", "deleted"],
];

const isAllowed = (from: FileStatus, action: FileAction) =>
  ALLOWED.some(([f, a]) => f === from && a === action);

const DISALLOWED = FILE_STATUSES.flatMap((from) =>
  ACTIONS.filter((action) => !isAllowed(from, action)).map((action) => [from, action] as const),
);

describe("file status state machine", () => {
  it.each(ALLOWED)("%s --%s--> %s", (from, action, to) => {
    expect(canTransition(from, action)).toBe(true);
    expect(assertTransition(from, action)).toBe(to);
  });

  it.each(DISALLOWED)("refuses %s --%s", (from, action) => {
    expect(canTransition(from, action)).toBe(false);
    expect(() => assertTransition(from, action)).toThrow(AppException);
  });

  it("covers every status and action pair", () => {
    expect(ALLOWED.length + DISALLOWED.length).toBe(FILE_STATUSES.length * ACTIONS.length);
  });

  it("throws FILE_INVALID_STATE (409) with the status and action in the detail", () => {
    try {
      assertTransition("rejected", "complete");
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(AppException);
      expect(err).toMatchObject({
        code: "FILE_INVALID_STATE",
        status: 409,
        detail: "A rejected file can't be completed.",
      });
    }
  });

  it("never leaves a terminal status", () => {
    for (const terminal of ["rejected", "expired"] as const) {
      expect(ACTIONS.filter((action) => canTransition(terminal, action))).toEqual([]);
    }
    expect(ACTIONS.filter((action) => canTransition("deleted", action))).toEqual(["purge"]);
  });

  it("exposes the from-statuses for conditional updates", () => {
    expect(allowedFrom("reject")).toEqual(["pending", "processing"]);
    expect(allowedFrom("complete")).toEqual(["pending"]);
  });
});

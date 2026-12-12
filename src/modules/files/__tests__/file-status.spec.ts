import { describe, expect, it } from "vitest";
import { AppException } from "@/core/errors/index.js";
import {
  allowedFrom,
  assertReady,
  assertTransition,
  canTransition,
  FILE_STATUSES,
  type FileAction,
  type FileStatus,
  readyStorageKey,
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

describe("assertReady", () => {
  it("accepts a ready file", () => {
    expect(() => assertReady("ready", "attached")).not.toThrow();
  });

  it.each(["pending", "processing"] as const)(
    "throws FILE_NOT_READY with the default detail for a %s file",
    (status) => {
      expect(() => assertReady(status, "attached")).toThrow(
        expect.objectContaining({
          code: "FILE_NOT_READY",
          detail: "The file is still being processed.",
        }),
      );
    },
  );

  it.each(["rejected", "expired", "deleted"] as const)(
    "names the %s status and what was attempted",
    (status) => {
      expect(() => assertReady(status, "attached")).toThrow(
        expect.objectContaining({
          code: "FILE_NOT_READY",
          detail: `A ${status} file can't be attached.`,
        }),
      );
    },
  );
});

describe("readyStorageKey", () => {
  const file = (status: FileStatus, storageKey: string | null = "owners/o/receipt/f") => ({
    id: "f",
    status,
    storageKey,
  });

  it("returns the key of a ready file", () => {
    expect(readyStorageKey(file("ready"))).toBe("owners/o/receipt/f");
  });

  it.each(["pending", "processing"] as const)(
    "throws FILE_NOT_READY (409) for a %s file, which is still on its way",
    (status) => {
      expect(() => readyStorageKey(file(status, null))).toThrow(
        expect.objectContaining({
          code: "FILE_NOT_READY",
          status: 409,
          detail: "The file is still being processed.",
        }),
      );
    },
  );

  it.each(["rejected", "expired", "deleted"] as const)(
    "throws FILE_NOT_READY naming the %s status, which will never be ready",
    (status) => {
      expect(() => readyStorageKey(file(status))).toThrow(
        expect.objectContaining({
          code: "FILE_NOT_READY",
          detail: `A ${status} file can't be served.`,
        }),
      );
    },
  );

  it("treats a ready file without a key as a bug, not a client error", () => {
    expect(() => readyStorageKey(file("ready", null))).toThrow("Ready file f has no storage key");
    expect(() => readyStorageKey(file("ready", null))).not.toThrow(AppException);
  });
});

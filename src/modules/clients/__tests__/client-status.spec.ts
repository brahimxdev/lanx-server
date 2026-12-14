import { describe, expect, it } from "vitest";
import {
  allowedFrom,
  CLIENT_STATUSES,
  type ClientAction,
  type ClientStatus,
  canTransition,
  targetOf,
} from "../domain/client-status.js";

const ACTIONS: readonly ClientAction[] = ["archive", "restore"];

const ALLOWED: ReadonlyArray<[ClientStatus, ClientAction, ClientStatus]> = [
  ["active", "archive", "archived"],
  ["archived", "restore", "active"],
];

const isAllowed = (from: ClientStatus, action: ClientAction) =>
  ALLOWED.some(([f, a]) => f === from && a === action);

const DISALLOWED = CLIENT_STATUSES.flatMap((from) =>
  ACTIONS.filter((action) => !isAllowed(from, action)).map((action) => [from, action] as const),
);

describe("client status state machine", () => {
  it.each(ALLOWED)("%s --%s--> %s", (from, action, to) => {
    expect(canTransition(from, action)).toBe(true);
    expect(targetOf(action)).toBe(to);
  });

  // TRD §5: these are no-ops (the action is idempotent), not errors.
  it.each(DISALLOWED)("doesn't move %s with %s", (from, action) => {
    expect(canTransition(from, action)).toBe(false);
  });

  it("covers every status and action pair", () => {
    expect(DISALLOWED).toEqual([
      ["active", "restore"],
      ["archived", "archive"],
    ]);
    expect(ALLOWED.length + DISALLOWED.length).toBe(CLIENT_STATUSES.length * ACTIONS.length);
  });

  it("exposes the from-statuses for conditional updates", () => {
    expect(allowedFrom("archive")).toEqual(["active"]);
    expect(allowedFrom("restore")).toEqual(["archived"]);
  });
});

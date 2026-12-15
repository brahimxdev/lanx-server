import { describe, expect, it } from "vitest";
import { AppException } from "@/core/errors/index.js";
import {
  allowedFrom,
  assertTransition,
  canTransition,
  PROPOSAL_STATUSES,
  type ProposalAction,
  type ProposalStatus,
  targetOf,
} from "../domain/proposal-status.js";

const ACTIONS: readonly ProposalAction[] = [
  "edit",
  "delete",
  "send",
  "accept",
  "decline",
  "expire",
  "revise",
  "view",
];

const ALLOWED: ReadonlyArray<[ProposalStatus, ProposalAction, ProposalStatus | null]> = [
  ["draft", "edit", "draft"],
  ["draft", "delete", null],
  ["draft", "send", "sent"],
  ["sent", "accept", "accepted"],
  ["sent", "decline", "declined"],
  ["sent", "expire", "expired"],
  ["sent", "revise", "draft"],
  ["declined", "revise", "draft"],
  ["expired", "revise", "draft"],
  ["sent", "view", "sent"],
];

const isAllowed = (from: ProposalStatus, action: ProposalAction) =>
  ALLOWED.some(([f, a]) => f === from && a === action);

const DISALLOWED = PROPOSAL_STATUSES.flatMap((from) =>
  ACTIONS.filter((action) => !isAllowed(from, action)).map((action) => [from, action] as const),
);

describe("proposal status", () => {
  it.each(ALLOWED)("%s --%s--> %s", (from, action, to) => {
    expect(canTransition(from, action)).toBe(true);
    expect(assertTransition(from, action)).toBe(to);
    expect(targetOf(action)).toBe(to);
    expect(allowedFrom(action)).toContain(from);
  });

  it.each(DISALLOWED)("rejects %s --%s--> with 409 PROPOSAL_INVALID_STATE", (from, action) => {
    expect(canTransition(from, action)).toBe(false);
    expect(allowedFrom(action)).not.toContain(from);
    try {
      assertTransition(from, action);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(AppException);
      expect(err).toMatchObject({ code: "PROPOSAL_INVALID_STATE", status: 409 });
    }
  });

  it("names the status and action in the detail", () => {
    expect(() => assertTransition("accepted", "revise")).toThrow(
      expect.objectContaining({ detail: "An accepted proposal can't be revised." }),
    );
  });

  it("never leaves accepted", () => {
    expect(ACTIONS.filter((action) => canTransition("accepted", action))).toEqual([]);
  });
});

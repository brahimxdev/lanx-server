import { describe, expect, it } from "vitest";
import { AppException } from "@/core/errors/index.js";
import {
  allowedFrom,
  assertTransition,
  canTransition,
  CONTRACT_STATUSES,
  type ContractAction,
  type ContractStatus,
  targetOf,
} from "../domain/contract-status.js";

const ACTIONS: readonly ContractAction[] = [
  "edit",
  "delete",
  "send",
  "view",
  "sign",
  "revise",
  "void",
];

const ALLOWED: ReadonlyArray<[ContractStatus, ContractAction, ContractStatus | null]> = [
  ["draft", "edit", "draft"],
  ["draft", "delete", null],
  ["draft", "send", "sent"],
  ["draft", "void", "void"],
  ["sent", "view", "sent"],
  ["sent", "sign", "signed"],
  ["sent", "revise", "draft"],
  ["sent", "void", "void"],
];

const isAllowed = (from: ContractStatus, action: ContractAction) =>
  ALLOWED.some(([f, a]) => f === from && a === action);

const DISALLOWED = CONTRACT_STATUSES.flatMap((from) =>
  ACTIONS.filter((action) => !isAllowed(from, action)).map((action) => [from, action] as const),
);

describe("contract status", () => {
  it.each(ALLOWED)("%s --%s--> %s", (from, action, to) => {
    expect(canTransition(from, action)).toBe(true);
    expect(assertTransition(from, action)).toBe(to);
  });

  it.each(DISALLOWED)("rejects %s --%s--> with 409 CONTRACT_INVALID_STATE", (from, action) => {
    expect(canTransition(from, action)).toBe(false);
    let err: unknown;
    try {
      assertTransition(from, action);
    } catch (error) {
      err = error;
    }
    expect(err).toBeInstanceOf(AppException);
    expect(err).toMatchObject({ code: "CONTRACT_INVALID_STATE", status: 409 });
  });

  it("covers every status and action pair", () => {
    expect(ALLOWED.length + DISALLOWED.length).toBe(CONTRACT_STATUSES.length * ACTIONS.length);
  });

  it("signed and void are final", () => {
    expect(ACTIONS.filter((a) => canTransition("signed", a))).toEqual([]);
    expect(ACTIONS.filter((a) => canTransition("void", a))).toEqual([]);
  });

  it("exposes from lists and targets", () => {
    expect(allowedFrom("void")).toEqual(["draft", "sent"]);
    expect(allowedFrom("revise")).toEqual(["sent"]);
    expect(targetOf("revise")).toBe("draft");
    expect(targetOf("delete")).toBeNull();
  });
});

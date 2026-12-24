import { describe, expect, it } from "vitest";
import { allowedFrom, canTransition, targetOf } from "../domain/milestone-status.js";

describe("milestone status", () => {
  it.each([
    ["pending", "complete", true],
    ["completed", "complete", false],
    ["completed", "reopen", true],
    ["pending", "reopen", false],
  ] as const)("%s --%s--> allowed: %s", (from, action, allowed) => {
    expect(canTransition(from, action)).toBe(allowed);
  });

  it("exposes from lists and targets", () => {
    expect(allowedFrom("complete")).toEqual(["pending"]);
    expect(targetOf("complete")).toBe("completed");
    expect(allowedFrom("reopen")).toEqual(["completed"]);
    expect(targetOf("reopen")).toBe("pending");
  });
});

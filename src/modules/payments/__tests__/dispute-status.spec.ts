import { describe, expect, it } from "vitest";
import { countsAsLost, DISPUTE_STATUSES } from "../domain/dispute-status.js";

describe("dispute status", () => {
  it("counts only lost and prevented disputes as lost money", () => {
    expect(DISPUTE_STATUSES.filter(countsAsLost)).toEqual(["lost", "prevented"]);
  });
});

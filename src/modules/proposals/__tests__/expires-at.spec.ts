import { describe, expect, it } from "vitest";
import { expiresAtFor, todayIn } from "../domain/expires-at.js";

describe("expiresAtFor", () => {
  it.each([
    ["2027-03-14", "America/New_York", "2027-03-15T04:00:00.000Z"],
    ["2027-03-13", "America/New_York", "2027-03-14T05:00:00.000Z"],
    ["2027-11-06", "America/New_York", "2027-11-07T04:00:00.000Z"],
    ["2027-11-07", "America/New_York", "2027-11-08T05:00:00.000Z"],
    ["2027-03-14", "Africa/Lagos", "2027-03-14T23:00:00.000Z"],
    ["2027-12-31", "UTC", "2028-01-01T00:00:00.000Z"],
    ["2028-02-28", "Asia/Kolkata", "2028-02-28T18:30:00.000Z"],
  ])("ends %s in %s at %s", (validUntilOn, timeZone, expected) => {
    expect(expiresAtFor(validUntilOn, timeZone).toISOString()).toBe(expected);
  });

  it("handles a zone whose midnight is skipped by DST", () => {
    // Santiago springs forward at 00:00 local, so 2027-09-05 starts at 01:00 (-03:00).
    expect(expiresAtFor("2027-09-04", "America/Santiago").toISOString()).toBe(
      "2027-09-05T04:00:00.000Z",
    );
  });

  it("handles a zone whose midnight falls back into the previous day", () => {
    expect(expiresAtFor("2027-04-03", "America/Santiago").toISOString()).toBe(
      "2027-04-04T04:00:00.000Z",
    );
  });
});

describe("todayIn", () => {
  const instant = new Date("2027-03-15T03:30:00.000Z");

  it.each([
    ["America/New_York", "2027-03-14"],
    ["UTC", "2027-03-15"],
    ["Africa/Lagos", "2027-03-15"],
    ["Pacific/Honolulu", "2027-03-14"],
  ])("in %s is %s", (timeZone, expected) => {
    expect(todayIn(timeZone, instant)).toBe(expected);
  });

  it("agrees with expiresAtFor at the boundary", () => {
    const end = expiresAtFor("2027-03-14", "America/New_York");
    expect(todayIn("America/New_York", new Date(end.getTime() - 1))).toBe("2027-03-14");
    expect(todayIn("America/New_York", end)).toBe("2027-03-15");
  });
});

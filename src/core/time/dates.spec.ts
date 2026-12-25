import { describe, expect, it } from "vitest";
import { addDays, todayIn } from "./dates.js";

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
});

describe("addDays", () => {
  it.each([
    ["2027-01-15", 0, "2027-01-15"],
    ["2027-01-31", 1, "2027-02-01"],
    ["2027-04-20", 14, "2027-05-04"],
    ["2027-12-31", 1, "2028-01-01"],
    ["2028-02-28", 1, "2028-02-29"],
    ["2028-02-29", 1, "2028-03-01"],
    ["2027-02-28", 1, "2027-03-01"],
    ["2028-02-29", 365, "2029-02-28"],
    ["2027-03-13", 2, "2027-03-15"],
    ["2027-03-01", -1, "2027-02-28"],
  ])("%s plus %i days is %s", (dateOn, days, expected) => {
    expect(addDays(dateOn, days)).toBe(expected);
  });
});

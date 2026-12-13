import { describe, expect, it } from "vitest";
import { DEFAULT_TIMEZONE, isSupportedTimezone } from "../domain/timezones.js";

describe("isSupportedTimezone", () => {
  it.each(["UTC", "Europe/London", "Africa/Lagos", "America/New_York"])("accepts %s", (tz) => {
    expect(isSupportedTimezone(tz)).toBe(true);
  });

  it.each(["", "Mars/Olympus_Mons", "europe/london", "GMT+1"])("refuses %j", (tz) => {
    expect(isSupportedTimezone(tz)).toBe(false);
  });

  it("accepts the default", () => {
    expect(isSupportedTimezone(DEFAULT_TIMEZONE)).toBe(true);
  });
});

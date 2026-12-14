import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { updateProfileRequestSchema } from "../users.schemas.js";

const accepts = (body: unknown) => updateProfileRequestSchema.safeParse(body).success;

describe("updateProfileRequestSchema", () => {
  it.each(["UTC", "Europe/London", "Africa/Lagos"])("accepts timezone %s", (timezone) => {
    expect(accepts({ timezone })).toBe(true);
  });

  it.each(["Mars/Olympus_Mons", "europe/london", "", "GMT+1"])(
    "refuses timezone %j",
    (timezone) => {
      expect(accepts({ timezone })).toBe(false);
    },
  );

  it("refuses an empty body", () => {
    expect(accepts({})).toBe(false);
  });

  it("refuses an unknown field", () => {
    expect(accepts({ name: "Ada", email: "ada@example.com" })).toBe(false);
  });

  it("trims the name, and refuses a blank one or one over 100 characters", () => {
    expect(updateProfileRequestSchema.parse({ name: "  Ada  " })).toEqual({ name: "Ada" });
    expect(accepts({ name: "   " })).toBe(false);
    expect(accepts({ name: "a".repeat(100) })).toBe(true);
    expect(accepts({ name: "a".repeat(101) })).toBe(false);
  });

  it("accepts an avatar id or null, and refuses anything else", () => {
    expect(accepts({ avatarFileId: randomUUID() })).toBe(true);
    expect(accepts({ avatarFileId: null })).toBe(true);
    expect(accepts({ avatarFileId: "not-a-uuid" })).toBe(false);
  });
});

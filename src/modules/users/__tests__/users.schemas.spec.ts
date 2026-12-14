import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  updateBusinessProfileRequestSchema,
  updateProfileRequestSchema,
} from "../users.schemas.js";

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
    expect(accepts({ firstName: "Ada", email: "ada@example.com" })).toBe(false);
  });

  it("trims the first name, and refuses a blank, null or over-100-character one", () => {
    expect(updateProfileRequestSchema.parse({ firstName: "  Ada  " })).toEqual({
      firstName: "Ada",
    });
    expect(accepts({ firstName: "   " })).toBe(false);
    expect(accepts({ firstName: null })).toBe(false);
    expect(accepts({ firstName: "a".repeat(100) })).toBe(true);
    expect(accepts({ firstName: "a".repeat(101) })).toBe(false);
  });

  it("trims the last name, accepts null or blank to clear it, and refuses one over 100", () => {
    expect(updateProfileRequestSchema.parse({ lastName: " King " })).toEqual({ lastName: "King" });
    expect(updateProfileRequestSchema.parse({ lastName: "  " })).toEqual({ lastName: "" });
    expect(accepts({ lastName: null })).toBe(true);
    expect(accepts({ lastName: "a".repeat(101) })).toBe(false);
  });

  it("refuses the old name field", () => {
    expect(accepts({ name: "Ada" })).toBe(false);
  });

  it("accepts an avatar id or null, and refuses anything else", () => {
    expect(accepts({ avatarFileId: randomUUID() })).toBe(true);
    expect(accepts({ avatarFileId: null })).toBe(true);
    expect(accepts({ avatarFileId: "not-a-uuid" })).toBe(false);
  });
});

describe("updateBusinessProfileRequestSchema", () => {
  const acceptsBusiness = (body: unknown) =>
    updateBusinessProfileRequestSchema.safeParse(body).success;

  it.each(["GB", "NG", "US"])("accepts country %s", (country) => {
    expect(acceptsBusiness({ country })).toBe(true);
  });

  it.each(["gb", "Gb", "GBR", "G", "", "UK", "EU", "ZZ"])("refuses country %j", (country) => {
    expect(acceptsBusiness({ country })).toBe(false);
  });

  it.each(["web_developer", "other", null])("accepts profession %j", (profession) => {
    expect(acceptsBusiness({ profession })).toBe(true);
  });

  it.each(["Web developer", "web-developer", "WEB_DEVELOPER", "wizard", ""])(
    "refuses profession %j",
    (profession) => {
      expect(acceptsBusiness({ profession })).toBe(false);
    },
  );

  it("caps professionOther at 100 characters", () => {
    expect(acceptsBusiness({ professionOther: "a".repeat(100) })).toBe(true);
    expect(acceptsBusiness({ professionOther: "a".repeat(101) })).toBe(false);
  });

  it.each(["https://lovelace.dev", "http://lovelace.dev/about"])(
    "accepts website %s",
    (website) => {
      expect(acceptsBusiness({ website })).toBe(true);
    },
  );

  it.each(["ftp://lovelace.dev", "lovelace.dev", `https://${"a".repeat(200)}.dev`])(
    "refuses website %j",
    (website) => {
      expect(acceptsBusiness({ website })).toBe(false);
    },
  );

  it("trims text, keeps empty strings for the mapper and enforces lengths", () => {
    expect(
      updateBusinessProfileRequestSchema.parse({ businessName: "  Ada  ", city: "  " }),
    ).toEqual({ businessName: "Ada", city: "" });
    expect(acceptsBusiness({ taxId: "a".repeat(50) })).toBe(true);
    expect(acceptsBusiness({ taxId: "a".repeat(51) })).toBe(false);
    expect(acceptsBusiness({ postalCode: "a".repeat(21) })).toBe(false);
  });

  it("accepts null on every field, a logo id, and refuses an unknown field", () => {
    expect(acceptsBusiness({ businessName: null, country: null, website: null })).toBe(true);
    expect(acceptsBusiness({ logoFileId: randomUUID() })).toBe(true);
    expect(acceptsBusiness({ logoFileId: "not-a-uuid" })).toBe(false);
    expect(acceptsBusiness({ currency: "GBP" })).toBe(false);
  });
});

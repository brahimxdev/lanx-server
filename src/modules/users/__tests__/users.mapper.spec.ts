import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { toBusinessProfilePatch, toBusinessProfileResponse } from "../users.mapper.js";
import type { BusinessProfileRow } from "../users.tables.js";

describe("toBusinessProfileResponse", () => {
  it("maps a missing row to null fields and the default payment terms", () => {
    expect(toBusinessProfileResponse(null, null)).toEqual({
      businessName: null,
      legalName: null,
      taxId: null,
      addressLine1: null,
      addressLine2: null,
      city: null,
      region: null,
      postalCode: null,
      country: null,
      phone: null,
      website: null,
      profession: null,
      professionOther: null,
      professionLabel: null,
      paymentTermsDays: 14,
      logoUrl: null,
      logoFileId: null,
      updatedAt: null,
    });
  });

  it("maps a row with its logo URL", () => {
    const logoFileId = randomUUID();
    const updatedAt = new Date("2026-12-14T10:00:00.000Z");
    const row: BusinessProfileRow = {
      ownerId: randomUUID(),
      businessName: "Lovelace Analytics",
      legalName: "Lovelace Analytics Ltd",
      taxId: "GB123456789",
      addressLine1: "1 Analytical St",
      addressLine2: null,
      city: "London",
      region: null,
      postalCode: "N1 1AA",
      country: "GB",
      phone: "+44 20 0000 0000",
      website: "https://lovelace.dev",
      profession: "data_analyst",
      professionOther: null,
      paymentTermsDays: 30,
      logoFileId,
      createdAt: updatedAt,
      updatedAt,
    };

    expect(toBusinessProfileResponse(row, "https://cdn.test/logo/x.webp")).toEqual({
      businessName: "Lovelace Analytics",
      legalName: "Lovelace Analytics Ltd",
      taxId: "GB123456789",
      addressLine1: "1 Analytical St",
      addressLine2: null,
      city: "London",
      region: null,
      postalCode: "N1 1AA",
      country: "GB",
      phone: "+44 20 0000 0000",
      website: "https://lovelace.dev",
      profession: "data_analyst",
      professionOther: null,
      professionLabel: "Data analyst",
      paymentTermsDays: 30,
      logoUrl: "https://cdn.test/logo/x.webp",
      logoFileId,
      updatedAt: "2026-12-14T10:00:00.000Z",
    });
  });
});

describe("toBusinessProfilePatch", () => {
  it("stores empty strings as null", () => {
    expect(toBusinessProfilePatch({ businessName: "", city: "London" })).toEqual({
      businessName: null,
      city: "London",
    });
  });

  it("keeps null, leaves absent fields out and drops logoFileId", () => {
    const patch = toBusinessProfilePatch({ taxId: null, logoFileId: randomUUID() });

    expect(patch).toEqual({ taxId: null });
    expect(patch).not.toHaveProperty("logoFileId");
    expect(patch).not.toHaveProperty("businessName");
  });

  it("is empty for an empty body", () => {
    expect(toBusinessProfilePatch({})).toEqual({});
  });

  it.each(["illustrator", null] as const)(
    "clears professionOther when profession becomes %j",
    (profession) => {
      expect(toBusinessProfilePatch({ profession })).toEqual({ profession, professionOther: null });
    },
  );

  it("keeps professionOther as sent with other", () => {
    expect(
      toBusinessProfilePatch({ profession: "other", professionOther: "Tattoo artist" }),
    ).toEqual({ profession: "other", professionOther: "Tattoo artist" });
  });

  it("leaves professionOther alone when only it is sent", () => {
    expect(toBusinessProfilePatch({ professionOther: "Tattoo artist" })).toEqual({
      professionOther: "Tattoo artist",
    });
  });

  it("passes professionOther through with another profession, for the database to refuse", () => {
    expect(
      toBusinessProfilePatch({ profession: "illustrator", professionOther: "Tattoo artist" }),
    ).toEqual({ profession: "illustrator", professionOther: "Tattoo artist" });
  });
});

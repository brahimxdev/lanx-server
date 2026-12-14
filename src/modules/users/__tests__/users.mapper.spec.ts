import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { toBusinessProfilePatch, toBusinessProfileResponse } from "../users.mapper.js";
import type { BusinessProfileRow } from "../users.tables.js";

describe("toBusinessProfileResponse", () => {
  it("maps a missing row to every field null and updatedAt null", () => {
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
});

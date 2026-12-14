import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { toClientPatch, toClientResponse } from "../clients.mapper.js";
import type { ClientRow } from "../clients.tables.js";

const createdAt = new Date("2026-12-14T09:00:00.000Z");
const updatedAt = new Date("2026-12-14T10:00:00.000Z");

const row = (overrides: Partial<ClientRow> = {}): ClientRow => ({
  id: randomUUID(),
  ownerId: randomUUID(),
  status: "active",
  companyName: "Acme Ltd",
  firstName: "Ada",
  lastName: "Obi",
  displayName: "Acme Ltd",
  email: "ada@acme.example",
  phone: "+234 801 234 5678",
  addressLine1: "12 Marina Road",
  addressLine2: "Floor 3",
  city: "Lagos",
  region: "Lagos",
  postalCode: "101001",
  country: "NG",
  taxId: "12345678-0001",
  notes: "Prefers invoices on the 1st.",
  archivedAt: null,
  createdAt,
  updatedAt,
  ...overrides,
});

describe("toClientResponse", () => {
  it("maps every column, dates as ISO strings, and leaves ownerId out", () => {
    const client = row();

    expect(toClientResponse(client)).toEqual({
      id: client.id,
      status: "active",
      companyName: "Acme Ltd",
      firstName: "Ada",
      lastName: "Obi",
      displayName: "Acme Ltd",
      email: "ada@acme.example",
      phone: "+234 801 234 5678",
      addressLine1: "12 Marina Road",
      addressLine2: "Floor 3",
      city: "Lagos",
      region: "Lagos",
      postalCode: "101001",
      country: "NG",
      taxId: "12345678-0001",
      notes: "Prefers invoices on the 1st.",
      archivedAt: null,
      createdAt: "2026-12-14T09:00:00.000Z",
      updatedAt: "2026-12-14T10:00:00.000Z",
    });
  });

  it("maps an archived client's archivedAt and keeps null fields null", () => {
    const archivedAt = new Date("2026-12-14T11:30:00.000Z");
    const response = toClientResponse(
      row({ status: "archived", archivedAt, lastName: null, phone: null, notes: null }),
    );

    expect(response).toMatchObject({
      status: "archived",
      archivedAt: "2026-12-14T11:30:00.000Z",
      lastName: null,
      phone: null,
      notes: null,
    });
  });
});

describe("toClientPatch", () => {
  it("stores an empty string as null", () => {
    expect(toClientPatch({ firstName: "", city: "", companyName: "Acme" })).toEqual({
      firstName: null,
      city: null,
      companyName: "Acme",
    });
  });

  it("keeps an explicit null, which clears the column", () => {
    expect(toClientPatch({ phone: null, notes: null })).toEqual({ phone: null, notes: null });
  });

  it("leaves missing and undefined keys out, so they stay unchanged", () => {
    const patch = toClientPatch({ phone: "+44 20 0000 0000", city: undefined });

    expect(patch).toEqual({ phone: "+44 20 0000 0000" });
    expect(patch).not.toHaveProperty("city");
  });

  it("passes every other value through as it is", () => {
    const body = {
      companyName: "Acme Ltd",
      country: "NG",
      email: "ada@acme.example",
      notes: "Prefers invoices on the 1st.",
    } as const;

    expect(toClientPatch(body)).toEqual(body);
  });
});

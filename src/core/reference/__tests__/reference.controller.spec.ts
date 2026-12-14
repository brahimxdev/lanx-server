import { describe, expect, it } from "vitest";
import { COUNTRY_CODES } from "../countries.js";
import { ReferenceController } from "../reference.controller.js";
import { PROFESSION_CODES } from "../professions.js";
import {
  countryListResponseSchema,
  currencyListResponseSchema,
  professionListResponseSchema,
} from "../reference.schemas.js";

describe("ReferenceController", () => {
  const controller = new ReferenceController();

  it("lists countries sorted by English name, matching the response schema", () => {
    const body = controller.listCountries();

    expect(countryListResponseSchema.safeParse(body).success).toBe(true);
    expect(body.data).toHaveLength(COUNTRY_CODES.length);
    const names = body.data.map((c) => c.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, "en")));
    expect(body.data.find((c) => c.code === "NG")).toEqual({
      code: "NG",
      name: "Nigeria",
      defaultCurrency: "NGN",
    });
  });

  it("lists currencies, matching the response schema", () => {
    const body = controller.listCurrencies();

    expect(currencyListResponseSchema.safeParse(body).success).toBe(true);
    expect(body.data.find((c) => c.code === "NGN")).toEqual({
      code: "NGN",
      name: "Nigerian Naira",
      symbol: "NGN",
      narrowSymbol: "₦",
      minorUnits: 2,
    });
  });

  it("lists every profession by category, then label, with other last", () => {
    const body = controller.listProfessions();

    expect(professionListResponseSchema.safeParse(body).success).toBe(true);
    expect(body.data).toHaveLength(PROFESSION_CODES.length);
    expect(body.data.at(-1)).toEqual({ code: "other", label: "Other", category: "other" });
    expect(body.data[0]?.category).toBe("development");
    const designers = body.data.filter((p) => p.category === "design").map((p) => p.label);
    expect(designers).toEqual([...designers].sort((a, b) => a.localeCompare(b, "en")));
  });
});

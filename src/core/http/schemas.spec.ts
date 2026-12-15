import { describe, expect, it } from "vitest";
import { z } from "zod";
import { MAX_MINOR_AMOUNT } from "../money/money.js";
import { minorAmount, quantity } from "./schemas.js";

describe("minorAmount", () => {
  it.each([0, 1, 204_250, MAX_MINOR_AMOUNT])("accepts %s", (value) => {
    expect(minorAmount.safeParse(value).success).toBe(true);
  });

  it.each([-1, 1.5, MAX_MINOR_AMOUNT + 1, "100", Number.NaN])("rejects %s", (value) => {
    expect(minorAmount.safeParse(value).success).toBe(false);
  });
});

describe("quantity", () => {
  it.each([0.001, 12.5, 1, 0.3, 999_999_999.999])("accepts %s", (value) => {
    expect(quantity.safeParse(value).success).toBe(true);
  });

  it.each([0, -1, 1.0001, 1e10, 0.1 + 0.2, 1_000_000_000, "1"])("rejects %s", (value) => {
    expect(quantity.safeParse(value).success).toBe(false);
  });

  it("converts to JSON Schema for OpenAPI", () => {
    expect(z.toJSONSchema(quantity)).toMatchObject({
      type: "number",
      exclusiveMinimum: 0,
      maximum: 999_999_999.999,
      multipleOf: 0.001,
    });
    expect(z.toJSONSchema(minorAmount)).toMatchObject({
      type: "integer",
      minimum: 0,
      maximum: MAX_MINOR_AMOUNT,
    });
  });
});

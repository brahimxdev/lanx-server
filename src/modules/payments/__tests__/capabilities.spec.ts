import { describe, expect, it } from "vitest";
import { COUNTRY_CODES } from "@/core/reference/countries.js";
import {
  capabilitiesToRequest,
  needsInternationalPayouts,
  payoutsActive,
} from "../domain/capabilities.js";

const ALWAYS = ["usd_card_payments", "crypto_payments"];

describe("capabilitiesToRequest", () => {
  it("asks for naira card and bank transfer in Nigeria", () => {
    expect(capabilitiesToRequest("NG")).toEqual([
      ...ALWAYS,
      "ngn_card_payments",
      "ngn_bank_transfer_payments",
    ]);
  });

  it("asks for mobile money exactly where its currencies are used", () => {
    const asked = COUNTRY_CODES.filter((country) =>
      capabilitiesToRequest(country).includes("mobile_money_payments"),
    );
    expect(asked.sort()).toEqual(
      "BF BJ CF CG CI CM GA GH GQ GW KE ML NE RW SN TD TG TZ UG ZM".split(" "),
    );
  });

  it.each(["US", "GB", "MW", "AQ"] as const)("asks only for card and crypto in %s", (country) => {
    expect(capabilitiesToRequest(country)).toEqual(ALWAYS);
  });
});

it("needs international payouts everywhere but Nigeria", () => {
  expect(needsInternationalPayouts("NG")).toBe(false);
  expect(needsInternationalPayouts("GH")).toBe(true);
  expect(needsInternationalPayouts("US")).toBe(true);
});

it("has payouts only when the capability is active", () => {
  expect(payoutsActive({ payouts: "active" })).toBe(true);
  expect(payoutsActive({ payouts: "pending" })).toBe(false);
  expect(payoutsActive({})).toBe(false);
});

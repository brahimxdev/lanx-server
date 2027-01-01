import { describe, expect, it } from "vitest";
import { MANUAL_PAYMENT_METHODS, PAYMENT_METHODS } from "../domain/payment.js";

describe("payment methods", () => {
  it("lets an owner record every method except crypto by hand", () => {
    const manual: readonly string[] = MANUAL_PAYMENT_METHODS;
    expect(PAYMENT_METHODS.filter((method) => !manual.includes(method))).toEqual(["crypto"]);
  });
});

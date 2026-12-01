import { describe, expect, it } from "vitest";
import { defineErrors, defineModuleErrors, errorTypeUri } from "./error-definition.js";

const def = { status: 409, title: "Conflict", detail: "Nope." };

describe("defineErrors", () => {
  it("attaches each key as the error's code", () => {
    const errors = defineErrors({ SOME_ERROR: def });
    expect(errors.SOME_ERROR).toEqual({ ...def, code: "SOME_ERROR" });
  });

  it("returns a frozen map", () => {
    expect(Object.isFrozen(defineErrors({ SOME_ERROR: def }))).toBe(true);
  });
});

describe("defineModuleErrors", () => {
  it("accepts codes that carry the module prefix", () => {
    const errors = defineModuleErrors("INVOICE", { INVOICE_NOT_EDITABLE: def });
    expect(errors.INVOICE_NOT_EDITABLE.code).toBe("INVOICE_NOT_EDITABLE");
  });

  it("rejects codes without the module prefix at compile time", () => {
    // @ts-expect-error: NOT_EDITABLE lacks the INVOICE_ prefix
    defineModuleErrors("INVOICE", { NOT_EDITABLE: def });
  });
});

describe("errorTypeUri", () => {
  it("kebab-cases the code", () => {
    expect(errorTypeUri("FILE_TOO_LARGE")).toBe("https://docs.lanx.app/errors/file-too-large");
  });
});

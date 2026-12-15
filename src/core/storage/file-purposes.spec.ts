import type { z } from "zod";
import {
  FILE_PURPOSES,
  filePurposeSchema,
  getPurpose,
  isAllowedDeclaredType,
  isUploadable,
  MAX_IMAGE_PIXELS,
  normalizeContentType,
  uploadPurposeSchema,
  type FilePurpose,
  type UploadPurpose,
} from "./file-purposes.js";

const MiB = 1024 * 1024;
const IMAGES = ["image/jpeg", "image/png", "image/webp"];

describe("FILE_PURPOSES", () => {
  it("has a policy for every purpose", () => {
    expect(Object.keys(FILE_PURPOSES).sort()).toEqual([...filePurposeSchema.options].sort());
  });

  it.each([
    ["avatar", "public", "upload", IMAGES, 5 * MiB, "image-avatar"],
    ["logo", "public", "upload", IMAGES, 5 * MiB, "image-logo"],
    ["receipt", "private", "upload", ["application/pdf", ...IMAGES], 10 * MiB, "image-receipt"],
    ["invoice_pdf", "private", "system", ["application/pdf"], 20 * MiB, "none"],
    ["contract_pdf", "private", "system", ["application/pdf"], 20 * MiB, "none"],
  ] as const)(
    "%s: %s, %s, types %j, max %d bytes, %s",
    (purpose, visibility, source, allowedTypes, maxBytes, processing) => {
      expect(getPurpose(purpose)).toEqual({
        visibility,
        source,
        allowedTypes,
        maxBytes,
        processing,
      });
    },
  );

  it("caps images at 50 megapixels", () => {
    expect(MAX_IMAGE_PIXELS).toBe(50_000_000);
  });

  it("never makes a non-image purpose public", () => {
    for (const policy of Object.values(FILE_PURPOSES)) {
      if (policy.visibility === "public") {
        expect(policy.allowedTypes.every((type) => type.startsWith("image/"))).toBe(true);
      }
    }
  });
});

describe("uploadPurposeSchema", () => {
  it("has the same type as UploadPurpose", () => {
    expectTypeOf<z.infer<typeof uploadPurposeSchema>>().toEqualTypeOf<UploadPurpose>();
  });

  it("lists exactly the purposes with source upload", () => {
    const fromRegistry = filePurposeSchema.options.filter(
      (p) => FILE_PURPOSES[p].source === "upload",
    );
    expect([...uploadPurposeSchema.options].sort()).toEqual(fromRegistry.sort());
  });

  it("refuses system purposes", () => {
    expect(uploadPurposeSchema.safeParse("invoice_pdf").success).toBe(false);
    expect(uploadPurposeSchema.safeParse("contract_pdf").success).toBe(false);
  });
});

describe("isUploadable", () => {
  it.each<[FilePurpose, boolean]>([
    ["avatar", true],
    ["logo", true],
    ["receipt", true],
    ["invoice_pdf", false],
    ["contract_pdf", false],
  ])("%s → %s", (purpose, expected) => {
    expect(isUploadable(purpose)).toBe(expected);
  });
});

describe("normalizeContentType", () => {
  it.each([
    ["image/PNG; x=y", "image/png"],
    [" Application/PDF ", "application/pdf"],
    ["image/jpeg;charset=binary", "image/jpeg"],
    ["", ""],
  ])("%j → %j", (input, expected) => {
    expect(normalizeContentType(input)).toBe(expected);
  });
});

describe("isAllowedDeclaredType", () => {
  it("accepts allowed types after normalising case and parameters", () => {
    expect(isAllowedDeclaredType("receipt", "image/PNG; x=y")).toBe(true);
    expect(isAllowedDeclaredType("receipt", "APPLICATION/PDF")).toBe(true);
    expect(isAllowedDeclaredType("avatar", "image/webp")).toBe(true);
  });

  it("refuses PDFs for public image purposes", () => {
    expect(isAllowedDeclaredType("avatar", "application/pdf")).toBe(false);
    expect(isAllowedDeclaredType("logo", "application/pdf")).toBe(false);
  });

  it.each(["image/svg+xml", "image/heic", "image/gif", "text/html", "application/octet-stream"])(
    "refuses %s for every purpose",
    (type) => {
      for (const purpose of filePurposeSchema.options) {
        expect(isAllowedDeclaredType(purpose, type)).toBe(false);
      }
    },
  );
});

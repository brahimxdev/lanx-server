import { checkSniffedType } from "../domain/type-check.js";

const IMAGES = ["image/jpeg", "image/png", "image/webp"];
const RECEIPT = ["application/pdf", ...IMAGES];

describe("checkSniffedType", () => {
  it.each([
    ["image/jpeg", "image/jpeg"],
    ["image/png", "image/png"],
    ["image/webp", "image/webp"],
  ])("accepts %s sniffed as %s", (declared, sniffed) => {
    expect(checkSniffedType(IMAGES, declared, sniffed)).toBe("ok");
  });

  it("accepts an image whose declared type is another image type", () => {
    expect(checkSniffedType(IMAGES, "image/png", "image/jpeg")).toBe("ok");
  });

  it("accepts a PDF declared and sniffed as a PDF", () => {
    expect(checkSniffedType(RECEIPT, "application/pdf", "application/pdf")).toBe("ok");
  });

  it("rejects a file nothing could be sniffed from as type_not_allowed", () => {
    expect(checkSniffedType(IMAGES, "image/png", undefined)).toBe("type_not_allowed");
  });

  it.each(["application/x-msdownload", "image/gif", "image/svg+xml", "text/html"])(
    "rejects a sniffed %s outside the allow-list as type_not_allowed",
    (sniffed) => {
      expect(checkSniffedType(IMAGES, "image/png", sniffed)).toBe("type_not_allowed");
    },
  );

  it("rejects a PDF for a purpose that only takes images as type_not_allowed", () => {
    expect(checkSniffedType(IMAGES, "image/png", "application/pdf")).toBe("type_not_allowed");
  });

  it("rejects an image declared as a PDF as type_mismatch", () => {
    expect(checkSniffedType(RECEIPT, "application/pdf", "image/png")).toBe("type_mismatch");
  });

  it("rejects a PDF declared as an image as type_mismatch", () => {
    expect(checkSniffedType(RECEIPT, "image/jpeg", "application/pdf")).toBe("type_mismatch");
  });
});

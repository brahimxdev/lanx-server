import { fileFixture } from "../../../../test/fixtures/files/fixtures.js";
import { ContentRejectedError } from "./content-rejected.error.js";
import { checkPdf } from "./pdf.processor.js";

const rejectionOf = async (promise: Promise<unknown>): Promise<string> => {
  const error = await promise.then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(ContentRejectedError);
  return (error as ContentRejectedError).reason;
};

describe("checkPdf", () => {
  it("returns a valid PDF's bytes unchanged", async () => {
    const pdf = fileFixture("receipt.pdf");

    expect(await checkPdf(pdf)).toBe(pdf);
  });

  it("rejects an encrypted PDF as pdf_encrypted", async () => {
    expect(await rejectionOf(checkPdf(fileFixture("encrypted.pdf")))).toBe("pdf_encrypted");
  });

  it.each([0.3, 0.6, 0.9])(
    "rejects a PDF truncated at %d of its length as corrupt",
    async (fraction) => {
      const pdf = fileFixture("receipt.pdf");
      const truncated = pdf.subarray(0, Math.floor(pdf.length * fraction));

      expect(await rejectionOf(checkPdf(truncated))).toBe("corrupt");
    },
  );

  it("rejects bytes that aren't a PDF as corrupt", async () => {
    expect(await rejectionOf(checkPdf(fileFixture("photo.jpg")))).toBe("corrupt");
  });
});

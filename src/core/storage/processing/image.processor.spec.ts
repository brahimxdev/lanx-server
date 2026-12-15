import sharp from "sharp";
import { fileFixture } from "../../../../test/fixtures/files/fixtures.js";
import { ContentRejectedError } from "./content-rejected.error.js";
import { processImage } from "./image.processor.js";

const rejectionOf = async (promise: Promise<unknown>): Promise<string> => {
  const error = await promise.then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(ContentRejectedError);
  return (error as ContentRejectedError).reason;
};

const solid = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: "#336699" } })
    .png()
    .toBuffer();

describe("processImage", () => {
  it("crops an avatar to exactly 512×512 WebP", async () => {
    const out = await processImage(fileFixture("photo.jpg"), "image-avatar");

    expect(out).toMatchObject({ contentType: "image/webp", width: 512, height: 512 });
    expect(await sharp(out.bytes).metadata()).toMatchObject({
      format: "webp",
      width: 512,
      height: 512,
    });
  });

  it("keeps a logo's alpha channel and never enlarges it", async () => {
    const out = await processImage(fileFixture("logo-alpha.png"), "image-logo");

    expect(out).toMatchObject({ contentType: "image/webp", width: 300, height: 200 });
    expect(await sharp(out.bytes).metadata()).toMatchObject({ format: "webp", hasAlpha: true });
  });

  it("fits a logo within 1024×1024", async () => {
    const out = await processImage(await solid(3000, 1500), "image-logo");

    expect(out).toMatchObject({ width: 1024, height: 512 });
  });

  it("re-encodes a receipt to JPEG with its longest side at most 4096", async () => {
    const out = await processImage(await solid(5000, 1000), "image-receipt");

    expect(out).toMatchObject({ contentType: "image/jpeg", width: 4096, height: 819 });
    expect((await sharp(out.bytes).metadata()).format).toBe("jpeg");
  });

  it("re-encodes a WebP receipt to JPEG", async () => {
    const out = await processImage(fileFixture("photo.webp"), "image-receipt");

    expect(out).toMatchObject({ contentType: "image/jpeg", width: 400, height: 300 });
  });

  it("strips EXIF, GPS included", async () => {
    const input = fileFixture("gps-exif.jpg");
    expect((await sharp(input).metadata()).exif).toBeDefined();

    const out = await processImage(input, "image-receipt");

    const metadata = await sharp(out.bytes).metadata();
    expect(metadata.exif).toBeUndefined();
    expect(metadata.orientation).toBeUndefined();
  });

  it("applies the EXIF orientation to the pixels", async () => {
    // Stored 300×200 with orientation 6: displayed 200×300.
    const out = await processImage(fileFixture("gps-exif.jpg"), "image-receipt");

    expect(out).toMatchObject({ width: 200, height: 300 });
  });

  it("rejects an image above 50 megapixels as image_too_large", async () => {
    expect(await rejectionOf(processImage(fileFixture("huge-60mp.png"), "image-avatar"))).toBe(
      "image_too_large",
    );
  });

  it("rejects a truncated JPEG as corrupt", async () => {
    expect(await rejectionOf(processImage(fileFixture("truncated.jpg"), "image-receipt"))).toBe(
      "corrupt",
    );
  });

  it("rejects bytes that aren't an image as corrupt", async () => {
    expect(await rejectionOf(processImage(fileFixture("renamed-exe.png"), "image-avatar"))).toBe(
      "corrupt",
    );
  });
});

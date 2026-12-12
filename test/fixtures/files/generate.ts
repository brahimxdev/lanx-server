
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PDFDocument, PDFName, StandardFonts } from "pdf-lib";
import sharp, { type Color } from "sharp";

const dir = import.meta.dirname;

const noise = (width: number, height: number) =>
  sharp({
    create: {
      width,
      height,
      channels: 3,
      background: "#808080",
      noise: { type: "gaussian", mean: 128, sigma: 40 },
    },
  });

const solid = (width: number, height: number, channels: 3 | 4, background: Color) =>
  sharp({ create: { width, height, channels, background } });

const pdf = async (text: string): Promise<PDFDocument> => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([595, 842]).drawText(text, { x: 50, y: 780, size: 18, font });
  return doc;
};

const fixtures: Record<string, () => Promise<Buffer | Uint8Array>> = {
  // Valid inputs, one per purpose and type.
  "photo.jpg": () => noise(600, 400).jpeg({ quality: 80 }).toBuffer(),
  "photo.webp": () => noise(400, 300).webp({ quality: 80 }).toBuffer(),
  "logo-alpha.png": () => solid(300, 200, 4, { r: 20, g: 120, b: 200, alpha: 0.5 }).png().toBuffer(),
  "receipt.pdf": async () => (await pdf("Fuel receipt: 42.00 USD")).save(),

  // Rejections.
  // A Windows executable's DOS header ("MZ") followed by padding.
  "renamed-exe.png": async () => Buffer.concat([Buffer.from("MZ"), Buffer.alloc(510, 0x90)]),
  "png-declared-as-pdf.png": () => solid(64, 64, 3, "#c0392b").png().toBuffer(),
  // 8000 × 7500 = 60 megapixels, above MAX_IMAGE_PIXELS. Solid, so it compresses to little.
  "huge-60mp.png": () => solid(8000, 7500, 3, "#ffffff").png({ compressionLevel: 9 }).toBuffer(),
  // pdf-lib refuses a document whose trailer has /Encrypt; no real encryption is needed.
  "encrypted.pdf": async () => {
    const doc = await pdf("Encrypted");
    doc.context.trailerInfo.Encrypt = doc.context.obj({
      Filter: PDFName.of("Standard"),
      V: 1,
      R: 2,
      Length: 40,
      P: -4,
    });
    return doc.save({ useObjectStreams: false });
  },
  // Cut inside the scan data, after a readable header.
  "truncated.jpg": async () => {
    const full = await noise(400, 300).jpeg({ quality: 90 }).toBuffer();
    return full.subarray(0, Math.floor(full.length * 0.6));
  },
  // Stored 300 × 200 with orientation 6 (rotate 90° clockwise to display) and a GPS position.
  "gps-exif.jpg": () =>
    noise(300, 200)
      .withExif({
        IFD0: { Make: "LanxTestCam" },
        IFD3: {
          GPSLatitudeRef: "N",
          GPSLatitude: "51/1 30/1 0/1",
          GPSLongitudeRef: "W",
          GPSLongitude: "0/1 7/1 0/1",
        },
      })
      .withMetadata({ orientation: 6 })
      .jpeg({ quality: 80 })
      .toBuffer(),
};

for (const [name, build] of Object.entries(fixtures)) {
  const bytes = await build();
  await writeFile(join(dir, name), bytes);
  console.log(`${name}: ${bytes.length} bytes`);
}

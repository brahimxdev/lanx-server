import { readFileSync } from "node:fs";
import { join } from "node:path";

export type FileFixture =
  | "photo.jpg"
  | "photo.webp"
  | "logo-alpha.png"
  | "receipt.pdf"
  | "renamed-exe.png"
  | "png-declared-as-pdf.png"
  | "huge-60mp.png"
  | "encrypted.pdf"
  | "truncated.jpg"
  | "gps-exif.jpg";

/** A fixture made by `generate.ts` in this folder. */
export const fileFixture = (name: FileFixture): Buffer => readFileSync(join(import.meta.dirname, name));

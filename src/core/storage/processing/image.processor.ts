import sharp, { type Sharp } from "sharp";
import { type ImageProcessing, MAX_IMAGE_PIXELS } from "../file-purposes.js";
import { ContentRejectedError } from "./content-rejected.error.js";

export interface ProcessedImage {
  bytes: Buffer;
  contentType: string;
  width: number;
  height: number;
}

interface Encoding {
  contentType: string;
  apply: (image: Sharp) => Sharp;
}

const ENCODINGS: Readonly<Record<ImageProcessing, Encoding>> = {
  "image-avatar": {
    contentType: "image/webp",
    apply: (image) => image.resize(512, 512, { fit: "cover" }).webp({ quality: 82 }),
  },
  "image-logo": {
    contentType: "image/webp",
    apply: (image) =>
      image.resize(1024, 1024, { fit: "inside", withoutEnlargement: true }).webp({ quality: 90 }),
  },
  "image-receipt": {
    contentType: "image/jpeg",
    apply: (image) =>
      image
        .resize(4096, 4096, { fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 85, mozjpeg: true }),
  },
};

const PIXEL_LIMIT_ERROR = /pixel limit/i;

/**
 * Decodes and re-encodes an image, so its original bytes are never stored. EXIF orientation is
 * applied first; sharp drops the metadata (EXIF and GPS included) from the output by default,
 * so never call `withMetadata()`, `keepMetadata()` or `keepExif()` here.
 */
export const processImage = async (
  bytes: Buffer,
  processing: ImageProcessing,
): Promise<ProcessedImage> => {
  const { contentType, apply } = ENCODINGS[processing];
  try {
    const image = sharp(bytes, { limitInputPixels: MAX_IMAGE_PIXELS, failOn: "error" }).rotate();
    const { data, info } = await apply(image).toBuffer({ resolveWithObject: true });
    return { bytes: data, contentType, width: info.width, height: info.height };
  } catch (error) {
    const reason =
      error instanceof Error && PIXEL_LIMIT_ERROR.test(error.message) ? "image_too_large" : "corrupt";
    throw new ContentRejectedError(reason, { cause: error });
  }
};

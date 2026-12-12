import { PDFDocument } from "pdf-lib";
import { ContentRejectedError } from "./content-rejected.error.js";

/**
 * Checks that the bytes are a readable, unencrypted PDF with at least one page. The bytes are
 * returned unchanged: PDFs are kept as uploaded and stay private behind short-lived URLs.
 *
 * Encryption is read from `isEncrypted` rather than by catching `EncryptedPDFError`: pdf-lib is
 * compiled to ES5, so `instanceof` checks on its errors are always false.
 */
export const checkPdf = async (bytes: Buffer): Promise<Buffer> => {
  let document: PDFDocument;
  try {
    document = await PDFDocument.load(bytes, {
      ignoreEncryption: true,
      throwOnInvalidObject: true,
      updateMetadata: false,
    });
  } catch (error) {
    throw new ContentRejectedError("corrupt", { cause: error });
  }
  if (document.isEncrypted) throw new ContentRejectedError("pdf_encrypted");
  if (document.getPageCount() === 0) throw new ContentRejectedError("corrupt");
  return bytes;
};

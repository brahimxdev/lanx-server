import { PDFDocument } from "pdf-lib";
import { ContentRejectedError } from "./content-rejected.error.js";

// Encryption is read from isEncrypted: pdf-lib is ES5, so instanceof on its errors is always false.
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

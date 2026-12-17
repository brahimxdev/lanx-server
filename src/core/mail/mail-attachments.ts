import type { Readable } from "node:stream";

export interface MailAttachmentLoader {
  open(fileId: string): Promise<Readable>;
}

export const MAIL_ATTACHMENT_LOADER = Symbol("MAIL_ATTACHMENT_LOADER");

export class MailAttachmentNotFoundError extends Error {
  override readonly name = "MailAttachmentNotFoundError";

  constructor(readonly fileId: string) {
    super(`Mail attachment ${fileId} not found`);
  }
}

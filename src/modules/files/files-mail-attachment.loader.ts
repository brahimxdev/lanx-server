import type { Readable } from "node:stream";
import { Injectable } from "@nestjs/common";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import { type MailAttachmentLoader, MailAttachmentNotFoundError } from "@/core/mail/index.js";
import { SystemFilesService } from "./system-files.service.js";

@Injectable()
export class FilesMailAttachmentLoader implements MailAttachmentLoader {
  constructor(private readonly systemFiles: SystemFilesService) {}

  async open(fileId: string): Promise<Readable> {
    try {
      return await this.systemFiles.openReadStream(fileId);
    } catch (error) {
      if (error instanceof AppException && error.code === PlatformErrors.NOT_FOUND.code) {
        throw new MailAttachmentNotFoundError(fileId);
      }
      throw error;
    }
  }
}

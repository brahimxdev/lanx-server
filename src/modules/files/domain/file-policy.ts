import { randomUUID } from "node:crypto";
import { detectContentType } from "@nestjs/storage";
import { AppException } from "@/core/errors/index.js";
import { FilesErrors } from "../files.errors.js";
import type { FileKindPolicy } from "./file-kinds.js";

export interface FileFacts {
  readonly contentType: string;
  readonly size: number;
}

export const SNIFF_BYTES = 16;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

export const checkUpload = (policy: FileKindPolicy, { contentType, size }: FileFacts): string => {
  const extension = policy.extensions[contentType];
  if (!extension) {
    throw new AppException(FilesErrors.FILE_TYPE_NOT_ALLOWED, {
      detail: `Allowed types: ${Object.keys(policy.extensions).join(", ")}.`,
    });
  }
  if (size > policy.maxBytes) {
    throw new AppException(FilesErrors.FILE_TOO_LARGE, {
      detail: `The file must be at most ${policy.maxSizeLabel}.`,
    });
  }
  return extension;
};

export const verifyContent = (policy: FileKindPolicy, file: FileFacts, head: Uint8Array) => {
  checkUpload(policy, file);
  if (detectContentType(head) !== file.contentType) {
    throw new AppException(FilesErrors.FILE_TYPE_NOT_ALLOWED, {
      detail: "The file's content does not match its declared type.",
    });
  }
};

export const incomingKey = (policy: FileKindPolicy, extension: string, incomingPrefix: string) =>
  `${incomingPrefix}/${policy.prefix}/${randomUUID()}.${extension}`;

export const isIncomingKeyOf = (policy: FileKindPolicy, key: string, incomingPrefix: string) =>
  new RegExp(`^${incomingPrefix}/${policy.prefix}/${UUID}\\.[a-z0-9]+$`).test(key);

export const promotedKey = (key: string, incomingPrefix: string) =>
  key.slice(incomingPrefix.length + 1);

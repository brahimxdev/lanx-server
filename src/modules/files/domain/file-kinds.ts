import type { DiskName } from "@/core/storage/index.js";

export interface FileKindPolicy {
  readonly disk: DiskName;
  readonly prefix: string;
  readonly extensions: Readonly<Record<string, string>>;
  readonly maxBytes: number;
  readonly maxSizeLabel: string;
}

const MB = 1024 * 1024;

export const fileKinds = {
  image: {
    disk: "public",
    prefix: "images",
    extensions: {
      "image/jpeg": "jpg",
      "image/png": "png",
      "image/gif": "gif",
      "image/webp": "webp",
    },
    maxBytes: 5 * MB,
    maxSizeLabel: "5 MB",
  },
  document: {
    disk: "private",
    prefix: "documents",
    extensions: { "application/pdf": "pdf" },
    maxBytes: 10 * MB,
    maxSizeLabel: "10 MB",
  },
} as const satisfies Record<string, FileKindPolicy>;

export type FileKind = keyof typeof fileKinds;

export const FILE_KINDS = Object.keys(fileKinds) as [FileKind, ...FileKind[]];

import { z } from "zod";

/**
 * The purpose registry: what may be stored, where, how big, and how it's processed.
 * It's code, not a table, and the client never decides any of it.
 * Adding a purpose means one entry here plus a Postgres enum migration.
 */

export const filePurposeSchema = z.enum(["avatar", "logo", "receipt", "invoice_pdf", "contract_pdf"]);
export type FilePurpose = z.infer<typeof filePurposeSchema>;

export type FileVisibility = "private" | "public";
export type FileSource = "upload" | "system";
export type FileProcessing = "image-avatar" | "image-logo" | "image-receipt" | "pdf-check" | "none";

export interface PurposePolicy {
  visibility: FileVisibility;
  source: FileSource;
  allowedTypes: readonly string[];
  maxBytes: number;
  processing: FileProcessing;
}

const MiB = 1024 * 1024;


export const MAX_IMAGE_PIXELS = 50_000_000;

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
const PDF_TYPE = "application/pdf";

export const FILE_PURPOSES = {
  avatar: {
    visibility: "public",
    source: "upload",
    allowedTypes: IMAGE_TYPES,
    maxBytes: 5 * MiB,
    processing: "image-avatar",
  },
  logo: {
    visibility: "public",
    source: "upload",
    allowedTypes: IMAGE_TYPES,
    maxBytes: 5 * MiB,
    processing: "image-logo",
  },
  receipt: {
    visibility: "private",
    source: "upload",
    allowedTypes: [PDF_TYPE, ...IMAGE_TYPES],
    maxBytes: 10 * MiB,
    processing: "image-receipt",
  },
  invoice_pdf: {
    visibility: "private",
    source: "system",
    allowedTypes: [PDF_TYPE],
    maxBytes: 20 * MiB,
    processing: "none",
  },
  contract_pdf: {
    visibility: "private",
    source: "system",
    allowedTypes: [PDF_TYPE],
    maxBytes: 20 * MiB,
    processing: "none",
  },
} as const satisfies Record<FilePurpose, PurposePolicy>;

type Registry = typeof FILE_PURPOSES;

type PurposesWhere<K extends keyof PurposePolicy, V> = {
  [P in FilePurpose]: Registry[P][K] extends V ? P : never;
}[FilePurpose];

export type PublicPurpose = PurposesWhere<"visibility", "public">;
export type PrivatePurpose = PurposesWhere<"visibility", "private">;
export type UploadPurpose = PurposesWhere<"source", "upload">;


export const uploadPurposeSchema = filePurposeSchema.extract([
  "avatar",
  "logo",
  "receipt",
] as const satisfies readonly UploadPurpose[]);

export const getPurpose = <P extends FilePurpose>(purpose: P): Registry[P] => FILE_PURPOSES[purpose];

export const isUploadable = (purpose: FilePurpose): purpose is UploadPurpose =>
  FILE_PURPOSES[purpose].source === "upload";

/** `"image/PNG; x=y"` → `"image/png"`. */
export const normalizeContentType = (contentType: string): string =>
  (contentType.split(";")[0] ?? "").trim().toLowerCase();

export const isAllowedDeclaredType = (purpose: FilePurpose, contentType: string): boolean =>
  (FILE_PURPOSES[purpose].allowedTypes as readonly string[]).includes(
    normalizeContentType(contentType),
  );

import type { FileRejectionReason } from "./file-status.js";

export type TypeCheckResult =
  "ok" | Extract<FileRejectionReason, "type_not_allowed" | "type_mismatch">;

const PDF_TYPE = "application/pdf";

const familyOf = (contentType: string): "image" | "pdf" | "other" => {
  if (contentType === PDF_TYPE) return "pdf";
  if (contentType.startsWith("image/")) return "image";
  return "other";
};

// Only the family must match: the stored type is always the sniffed or re-encoded one.
export const checkSniffedType = (
  allowedTypes: readonly string[],
  declaredType: string,
  sniffedType: string | undefined,
): TypeCheckResult => {
  if (sniffedType === undefined || !allowedTypes.includes(sniffedType)) return "type_not_allowed";
  return familyOf(sniffedType) === familyOf(declaredType) ? "ok" : "type_mismatch";
};

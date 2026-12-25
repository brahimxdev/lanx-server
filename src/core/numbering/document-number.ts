export const DOCUMENT_KINDS = ["proposal", "contract", "invoice"] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

export const DOCUMENT_PREFIXES = {
  proposal: "PRO",
  contract: "CON",
  invoice: "INV",
} as const satisfies Record<DocumentKind, string>;

export const formatDocumentNumber = (kind: DocumentKind, value: number): string =>
  `${DOCUMENT_PREFIXES[kind]}-${String(value).padStart(4, "0")}`;

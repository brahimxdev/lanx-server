export const PUBLIC_LINK_KINDS = ["proposals", "contracts"] as const;
export type PublicLinkKind = (typeof PUBLIC_LINK_KINDS)[number];

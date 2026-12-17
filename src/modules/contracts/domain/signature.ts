export const SIGNER_PARTIES = ["owner", "client"] as const;
export type SignerParty = (typeof SIGNER_PARTIES)[number];

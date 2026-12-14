import { z } from "zod";
import { STAGING_PREFIX } from "@/config/index.js";
import type { PrivatePurpose, PublicPurpose } from "./file-purposes.js";

const uuidSchema = z.uuid();

const assertUuid = (value: string, label: string): string => {
  if (!uuidSchema.safeParse(value).success) {
    throw new Error(`Invalid ${label} for a storage key: expected a UUID`);
  }
  return value;
};

export const stagingKey = (ownerId: string, fileId: string): string =>
  `${STAGING_PREFIX}/${assertUuid(ownerId, "ownerId")}/${assertUuid(fileId, "fileId")}`;

export const privateKey = (ownerId: string, purpose: PrivatePurpose, fileId: string): string =>
  `owners/${assertUuid(ownerId, "ownerId")}/${purpose}/${assertUuid(fileId, "fileId")}`;

// No owner id in public URLs.
export const publicKey = (purpose: PublicPurpose, fileId: string): string =>
  `${purpose}/${assertUuid(fileId, "fileId")}.webp`;

export const publicUrl = (baseUrl: string, key: string): string =>
  `${baseUrl.replace(/\/+$/, "")}/${key.replace(/^\/+/, "")}`;

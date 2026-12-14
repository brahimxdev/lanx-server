import { z } from "zod";
import { uuid } from "@/core/http/index.js";
import { isSupportedTimezone } from "./domain/timezones.js";

export const timezone = z.string().max(64).refine(isSupportedTimezone, "Unknown timezone");

export const userResponseSchema = z.object({
  id: z.uuid(),
  email: z.email(),
  name: z.string(),
  timezone: z.string(),
  emailVerified: z.boolean(),
  emailVerifiedAt: z.iso.datetime().nullable(),
  hasPassword: z.boolean(),
  avatarUrl: z.url().nullable(),
  avatarFileId: z.uuid().nullable(),
  createdAt: z.iso.datetime(),
});
export type UserResponse = z.infer<typeof userResponseSchema>;

/** `PATCH /me` (TRD §6). `avatarFileId: null` removes the avatar. */
export const updateProfileRequestSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(100).optional(),
    timezone: timezone.optional(),
    avatarFileId: uuid.nullable().optional(),
  })
  .refine((body) => Object.keys(body).length > 0, "Nothing to update");
export type UpdateProfileRequest = z.infer<typeof updateProfileRequestSchema>;

import { z } from "zod";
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

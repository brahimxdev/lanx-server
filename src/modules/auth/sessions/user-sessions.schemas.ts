import { z } from "zod";
import { SIGN_IN_METHODS } from "../auth.tables.js";

export const userSessionResponseSchema = z.object({
  id: z.uuid(),
  current: z.boolean(),
  deviceLabel: z.string().nullable(),
  signInMethod: z.enum(SIGN_IN_METHODS),
  userAgent: z.string().nullable(),
  ip: z.string().nullable(),
  createdAt: z.iso.datetime(),
  lastSignedInAt: z.iso.datetime(),
  lastActiveAt: z.iso.datetime(),
});
export type UserSessionResponse = z.infer<typeof userSessionResponseSchema>;

export const userSessionListResponseSchema = z.object({
  data: z.array(userSessionResponseSchema),
});
export type UserSessionListResponse = z.infer<typeof userSessionListResponseSchema>;

import { z } from "zod";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/config/index.js";
import { timezone, userResponseSchema } from "@/modules/users/users.schemas.js";

export const email = z.string().trim().toLowerCase().pipe(z.email().max(254));

/** The policy for a new password (TRD §5.3). Sign-in accepts any length up to the cap. */
export const password = z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH);

export const signUpRequestSchema = z.strictObject({
  email,
  password,
  name: z.string().trim().min(1).max(100),
  timezone: timezone.optional(),
});
export type SignUpRequest = z.infer<typeof signUpRequestSchema>;

export const signInRequestSchema = z.strictObject({
  email,
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});
export type SignInRequest = z.infer<typeof signInRequestSchema>;

/** Sign-up's only answer, whether the email was new or taken. */
export const SIGN_UP_ACCEPTED = {
  status: "pending_verification",
  detail: "Check your email to continue.",
} as const;

export const signUpResponseSchema = z.object({
  status: z.literal(SIGN_UP_ACCEPTED.status),
  detail: z.string(),
});
export type SignUpResponse = z.infer<typeof signUpResponseSchema>;

export const tokenResponseSchema = z.object({
  accessToken: z.string(),
  tokenType: z.literal("Bearer"),
  expiresIn: z.number().int().positive(),
  user: userResponseSchema,
});
export type TokenResponse = z.infer<typeof tokenResponseSchema>;

/** The token from `FRONTEND_DOMAIN/verify-email?token=…`, which the web app POSTs back. */
export const verifyEmailRequestSchema = z.strictObject({
  token: z.string().min(1).max(200),
});
export type VerifyEmailRequest = z.infer<typeof verifyEmailRequestSchema>;

/** The answer to a resend: a new link is on its way. */
export const VERIFICATION_SENT = {
  status: "verification_sent",
  detail: "Check your email for a new verification link.",
} as const;

export const verificationSentResponseSchema = z.object({
  status: z.literal(VERIFICATION_SENT.status),
  detail: z.string(),
});
export type VerificationSentResponse = z.infer<typeof verificationSentResponseSchema>;

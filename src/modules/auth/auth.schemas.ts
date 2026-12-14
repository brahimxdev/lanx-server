import { z } from "zod";
import {
  firstName,
  lastName,
  timezone,
  userResponseSchema,
} from "@/modules/users/users.schemas.js";
import {
  isAcceptablePassword,
  isCheckablePassword,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from "./domain/password-policy.js";

export const email = z.string().trim().toLowerCase().pipe(z.email().max(254));

/** The policy for a new password (TRD §5.3), counted in code points. */
export const password = z
  .string()
  .refine(
    isAcceptablePassword,
    `Must be ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters`,
  );

/** A password to check, not to set: any length up to the cap, so old passwords keep working. */
const existingPassword = z
  .string()
  .refine(isCheckablePassword, `Must be 1 to ${PASSWORD_MAX_LENGTH} characters`);

export const signUpRequestSchema = z.strictObject({
  email,
  password,
  firstName,
  lastName,
  timezone: timezone.optional(),
});
export type SignUpRequest = z.infer<typeof signUpRequestSchema>;

export const signInRequestSchema = z.strictObject({
  email,
  password: existingPassword,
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

export const passwordResetRequestSchema = z.strictObject({ email });
export type PasswordResetRequest = z.infer<typeof passwordResetRequestSchema>;

/** The answer to every reset request, whether or not the email has an account (TRD §9 row 3). */
export const PASSWORD_RESET_SENT = {
  status: "sent_if_exists",
  detail: "If an account with a password uses this email, a reset link is on its way.",
} as const;

export const passwordResetSentResponseSchema = z.object({
  status: z.literal(PASSWORD_RESET_SENT.status),
  detail: z.string(),
});
export type PasswordResetSentResponse = z.infer<typeof passwordResetSentResponseSchema>;

/** The token from `FRONTEND_DOMAIN/reset-password?token=…` and the new password. */
export const passwordResetConfirmSchema = z.strictObject({
  token: z.string().min(1).max(200),
  password,
});
export type PasswordResetConfirmRequest = z.infer<typeof passwordResetConfirmSchema>;

export const changePasswordRequestSchema = z.strictObject({
  currentPassword: existingPassword,
  newPassword: password,
});
export type ChangePasswordRequest = z.infer<typeof changePasswordRequestSchema>;

/** The package's `safeRedirectPath` cap. */
const REDIRECT_MAX_LENGTH = 2048;

/**
 * A path on the web app, never a URL: starts with one `/`, no backslash, printable ASCII only
 * (the package's own `safeRedirectPath` rule, checked here so a bad one is a `422`).
 */
export const relativePath = z
  .string()
  .max(REDIRECT_MAX_LENGTH)
  .regex(/^\/(?!\/)[\x21-\x7e]*$/, "Must be a relative path")
  .refine((value) => !value.includes("\\"), "Must be a relative path");

/** `GET /auth/oidc/:provider/login`. Not strict: a browser may carry other parameters. */
export const oidcLoginQuerySchema = z.object({ redirectTo: relativePath.optional() });
export type OidcLoginQuery = z.infer<typeof oidcLoginQuerySchema>;

/** `GET /auth/oidc/complete`. A bad `redirectTo` is dropped: a browser is on this URL. */
export const oidcCompleteQuerySchema = z.object({
  redirectTo: relativePath.optional().catch(undefined),
});
export type OidcCompleteQuery = z.infer<typeof oidcCompleteQuerySchema>;

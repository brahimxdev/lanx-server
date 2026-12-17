import { defineModuleErrors } from "@/core/errors/index.js";

export const AuthErrors = defineModuleErrors("AUTH", {
  AUTH_LINK_INVALID: {
    status: 400,
    title: "Link invalid",
    detail: "This link is invalid or has expired. Ask for a new one.",
  },
  AUTH_CODE_INVALID: {
    status: 400,
    title: "Code invalid",
    detail: "This code is wrong or has expired. Ask for a new one.",
  },
  AUTH_CSRF_HEADER_REQUIRED: {
    status: 403,
    title: "CSRF header required",
    detail: "This request must carry the X-Requested-With header.",
  },
  AUTH_EMAIL_ALREADY_VERIFIED: {
    status: 409,
    title: "Email already verified",
    detail: "Your email address is already verified.",
  },
  AUTH_PASSWORD_NOT_SET: {
    status: 409,
    title: "Password not set",
    detail: "Your account has no password. Use password reset to set one.",
  },
  // The three below only reach the web app as a lowercase `error` on the OIDC redirect (TRD §6).
  AUTH_OIDC_EMAIL_UNVERIFIED: {
    status: 403,
    title: "Provider email not verified",
    detail: "Your provider account has no verified email address.",
  },
  AUTH_OIDC_ACCOUNT_NOT_LINKABLE: {
    status: 403,
    title: "Account not linkable",
    detail:
      "An account with this email exists. Sign in with your password and verify your email first.",
  },
  AUTH_OIDC_FAILED: {
    status: 502,
    title: "Provider sign-in failed",
    detail: "Signing in with the provider failed. Try again.",
  },
});

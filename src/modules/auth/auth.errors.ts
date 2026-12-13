import { defineModuleErrors } from "@/core/errors/index.js";

export const AuthErrors = defineModuleErrors("AUTH", {
  AUTH_LINK_INVALID: {
    status: 400,
    title: "Link invalid",
    detail: "This link is invalid or has expired. Ask for a new one.",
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
});

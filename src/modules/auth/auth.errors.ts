import { defineModuleErrors } from "@/core/errors/index.js";

export const AuthErrors = defineModuleErrors("AUTH", {
  AUTH_CSRF_HEADER_REQUIRED: {
    status: 403,
    title: "CSRF header required",
    detail: "This request must carry the X-Requested-With header.",
  },
});

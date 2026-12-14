import { defineModuleErrors } from "@/core/errors/index.js";

export const ClientsErrors = defineModuleErrors("CLIENT", {
  CLIENT_ARCHIVED: {
    status: 409,
    title: "Client archived",
    detail: "This client is archived. Restore it before using it on a new document.",
  },
});

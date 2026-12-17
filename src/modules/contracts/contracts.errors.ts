import { defineModuleErrors } from "@/core/errors/index.js";

export const ContractsErrors = defineModuleErrors("CONTRACT", {
  CONTRACT_INVALID_STATE: {
    status: 409,
    title: "Contract in the wrong state",
    detail: "This action isn't allowed in the contract's current state.",
  },
  CONTRACT_NOT_SENDABLE: {
    status: 422,
    title: "Contract not sendable",
    detail: "Fix the listed problems before sending this contract.",
  },
  CONTRACT_CONTENT_CHANGED: {
    status: 409,
    title: "Contract content changed",
    detail: "This contract changed since you opened it. Reload it before signing.",
  },
  CONTRACT_PDF_NOT_READY: {
    status: 409,
    title: "Signed PDF not ready",
    detail: "The signed PDF isn't ready yet. Try again shortly.",
  },
});

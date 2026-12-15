import { defineModuleErrors } from "@/core/errors/index.js";

export const ProposalsErrors = defineModuleErrors("PROPOSAL", {
  PROPOSAL_INVALID_STATE: {
    status: 409,
    title: "Proposal in the wrong state",
    detail: "This action isn't allowed in the proposal's current state.",
  },
  PROPOSAL_NOT_SENDABLE: {
    status: 422,
    title: "Proposal not sendable",
    detail: "Fix the listed problems before sending this proposal.",
  },
});

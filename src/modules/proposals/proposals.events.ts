import { z } from "zod";
import { defineTopic, type TopicPayload } from "@/core/outbox/index.js";

const proposalPayload = z.object({
  proposalId: z.uuid(),
  ownerId: z.uuid(),
  revision: z.int().nonnegative(),
});

export const proposalSent = defineTopic({ name: "proposal.sent", payload: proposalPayload });
export type ProposalSent = TopicPayload<typeof proposalSent>;

export const proposalAccepted = defineTopic({
  name: "proposal.accepted",
  payload: proposalPayload,
});
export type ProposalAccepted = TopicPayload<typeof proposalAccepted>;

export const proposalDeclined = defineTopic({
  name: "proposal.declined",
  payload: proposalPayload,
});
export type ProposalDeclined = TopicPayload<typeof proposalDeclined>;

export const proposalExpired = defineTopic({ name: "proposal.expired", payload: proposalPayload });
export type ProposalExpired = TopicPayload<typeof proposalExpired>;

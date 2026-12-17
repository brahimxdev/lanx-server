import { z } from "zod";
import { defineTopic, type TopicPayload } from "@/core/outbox/index.js";

const contractPayload = z.object({
  contractId: z.uuid(),
  ownerId: z.uuid(),
  revision: z.int().nonnegative(),
});

export const contractDrafted = defineTopic({ name: "contract.drafted", payload: contractPayload });
export type ContractDrafted = TopicPayload<typeof contractDrafted>;

export const contractSent = defineTopic({ name: "contract.sent", payload: contractPayload });
export type ContractSent = TopicPayload<typeof contractSent>;

export const contractSigned = defineTopic({ name: "contract.signed", payload: contractPayload });
export type ContractSigned = TopicPayload<typeof contractSigned>;

export const contractVoided = defineTopic({ name: "contract.voided", payload: contractPayload });
export type ContractVoided = TopicPayload<typeof contractVoided>;

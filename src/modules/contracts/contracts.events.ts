import { z } from "zod";
import { defineTopic, type TopicPayload } from "@/core/outbox/index.js";

const contractPayload = z.object({
  contractId: z.uuid(),
  ownerId: z.uuid(),
  revision: z.int().nonnegative(),
});

export const contractSent = defineTopic({ name: "contract.sent", payload: contractPayload });
export type ContractSent = TopicPayload<typeof contractSent>;

export const contractSigned = defineTopic({ name: "contract.signed", payload: contractPayload });
export type ContractSigned = TopicPayload<typeof contractSigned>;

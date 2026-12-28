import { z } from "zod";
import { defineTopic, type TopicPayload } from "@/core/outbox/index.js";

export const milestoneCompleted = defineTopic({
  name: "milestone.completed",
  payload: z.object({ milestoneId: z.uuid(), projectId: z.uuid(), ownerId: z.uuid() }),
});
export type MilestoneCompleted = TopicPayload<typeof milestoneCompleted>;

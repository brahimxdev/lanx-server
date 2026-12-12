import { z } from "zod";
import { defineTopic, type TopicPayload } from "@/core/outbox/index.js";


export const fileUploaded = defineTopic({
  name: "file.uploaded",
  payload: z.object({ fileId: z.uuid(), ownerId: z.uuid() }),
});
export type FileUploaded = TopicPayload<typeof fileUploaded>;


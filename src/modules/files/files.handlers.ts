import { Injectable } from "@nestjs/common";
import { OnOutboxMessage, type OutboxHandlerContext } from "@nestjs/outbox";
import { parseTopicPayload, traceIdOf } from "@/core/outbox/index.js";
import { InjectProducer, type QueueProducer } from "@/core/queues/index.js";
import { fileUploaded } from "./files.events.js";
import { filesQueue, type FilesQueue } from "./files.queue.js";

@Injectable()
export class FilesHandlers {
  constructor(@InjectProducer(filesQueue) private readonly queue: QueueProducer<FilesQueue>) {}

  @OnOutboxMessage(fileUploaded.name, { consumer: "files.enqueue-processing" })
  async onFileUploaded(raw: unknown, { message }: OutboxHandlerContext): Promise<void> {
    const { fileId } = parseTopicPayload(fileUploaded, raw);
    // The relay runs outside the upload's trace: carry it on, so the job joins it.
    await this.queue.enqueue(
      "process-file",
      { fileId },
      { idempotencyKey: fileId, traceId: traceIdOf(message) },
    );
  }
}

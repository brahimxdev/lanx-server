import { Module } from "@nestjs/common";
import { QueueModule } from "@/core/queues/index.js";
import { mailQueue } from "./mail.queue.js";
import { MailService } from "./mail.service.js";

@Module({
  imports: [QueueModule.register(mailQueue)],
  providers: [MailService],
  exports: [MailService],
})
export class MailModule {}

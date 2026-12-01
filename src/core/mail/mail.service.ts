import { Injectable, Logger } from "@nestjs/common";
import { InjectProducer, JobAlreadyFailedError, type QueueProducer } from "@/core/queues/index.js";
import { mailQueue, type MailQueue } from "./mail.queue.js";

export interface WelcomeMailRequest {
  userId: string;
  to: string;
  name: string;
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

  constructor(@InjectProducer(mailQueue) private readonly producer: QueueProducer<MailQueue>) {}

  async sendWelcome({ userId, to, name }: WelcomeMailRequest): Promise<void> {
    try {
      await this.producer.enqueue("send-welcome", { to, name }, { idempotencyKey: userId });
    } catch (err) {
      if (!(err instanceof JobAlreadyFailedError)) throw err;
      this.logger.warn(`Welcome mail for user ${userId} failed before; not sending again`);
    }
  }
}

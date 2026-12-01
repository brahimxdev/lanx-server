import { Processor } from "@nestjs/bullmq";
import { MailError, Mailer, type MailSendResult } from "@nestjs/mail";
import { type JobContext, type JobHandlers, QueueProcessor } from "@/core/queues/index.js";
import { WelcomeMail } from "./templates/welcome.mail.js";
import { mailQueue, type MailJobResult, type MailQueue } from "./mail.queue.js";

@Processor(mailQueue.name, { concurrency: 5 })
export class MailProcessor extends QueueProcessor<MailQueue> {
  protected readonly definition = mailQueue;

  protected readonly handlers: JobHandlers<MailQueue> = {
   "send-welcome": async ({ to, name }, context) =>
      toResult(await this.mailer.send(WelcomeMail, { to, data: { name }, ...delivery(context) })),
  };

  constructor(private readonly mailer: Mailer) {
    super();
  }

  protected override isPermanent(error: unknown): boolean {
    return error instanceof MailError && error.permanent;
  }
}

const delivery = ({ job, signal }: JobContext) => ({
  signal,
  ...(job.id ? { idempotencyKey: job.id } : {}),
});

const toResult = ({ providerMessageId }: MailSendResult): MailJobResult => ({
  providerMessageId: providerMessageId ?? null,
});

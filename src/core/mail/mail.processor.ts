import { Processor } from "@nestjs/bullmq";
import { MailError, Mailer, type MailSendResult } from "@nestjs/mail";
import { type JobContext, type JobHandlers, QueueProcessor } from "@/core/queues/index.js";
import { InjectMailTemplates, type MailTemplates } from "./mail-templates.js";
import { mailQueue, type MailJobResult, type MailQueue } from "./mail.queue.js";

@Processor(mailQueue.name, { concurrency: 5 })
export class MailProcessor extends QueueProcessor<MailQueue> {
  protected readonly definition = mailQueue;

  protected readonly handlers: JobHandlers<MailQueue> = {
    "send-welcome": async ({ to, name }, context) =>
      toResult(
        await this.mailer.send(this.templates["send-welcome"], {
          to,
          data: { name },
          ...delivery(context),
        }),
      ),
    "send-account-exists": async ({ to }, context) =>
      toResult(
        await this.mailer.send(this.templates["send-account-exists"], {
          to,
          data: {},
          ...delivery(context),
        }),
      ),
    "send-verify-email": async ({ to, name, url }, context) =>
      toResult(
        await this.mailer.send(this.templates["send-verify-email"], {
          to,
          data: { name, url },
          ...delivery(context),
        }),
      ),
    "send-password-reset": async ({ to, url }, context) =>
      toResult(
        await this.mailer.send(this.templates["send-password-reset"], {
          to,
          data: { url },
          ...delivery(context),
        }),
      ),
  };

  constructor(
    private readonly mailer: Mailer,
    @InjectMailTemplates() private readonly templates: MailTemplates,
  ) {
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

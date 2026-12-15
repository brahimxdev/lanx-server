import { Inject, type Type } from "@nestjs/common";
import { Processor } from "@nestjs/bullmq";
import { type Mailable, MailError, Mailer, type MailSendResult } from "@nestjs/mail";
import { emailConfig, type EmailConfig } from "@/config/index.js";
import {
  type JobContext,
  type JobData,
  type JobHandlers,
  type JobName,
  QueueProcessor,
} from "@/core/queues/index.js";
import { InjectMailTemplates, type MailTemplates } from "./mail-templates.js";
import { mailQueue, type MailJobResult, type MailQueue } from "./mail.queue.js";

@Processor(mailQueue.name, { concurrency: 5 })
export class MailProcessor extends QueueProcessor<MailQueue> {
  protected readonly definition = mailQueue;

  protected readonly handlers: JobHandlers<MailQueue> = {
    "send-welcome": (data, context) => this.send("send-welcome", data, context),
    "send-account-exists": (data, context) => this.send("send-account-exists", data, context),
    "send-verify-email": (data, context) => this.send("send-verify-email", data, context),
    "send-password-reset": (data, context) => this.send("send-password-reset", data, context),
    "send-proposal": (data, context) => this.send("send-proposal", data, context),
    "send-proposal-accepted": (data, context) => this.send("send-proposal-accepted", data, context),
    "send-proposal-declined": (data, context) => this.send("send-proposal-declined", data, context),
  };

  private readonly fromAddress: string;

  constructor(
    private readonly mailer: Mailer,
    @InjectMailTemplates() private readonly templates: MailTemplates,
    @Inject(emailConfig.KEY) email: EmailConfig,
  ) {
    super();
    this.fromAddress = typeof email.from === "string" ? email.from : email.from.address;
  }

  protected override isPermanent(error: unknown): boolean {
    return error instanceof MailError && error.permanent;
  }

  private async send<Name extends JobName<MailQueue>>(
    name: Name,
    { to, replyTo, fromName, ...data }: JobData<MailQueue, Name>,
    context: JobContext,
  ): Promise<MailJobResult> {
    // TypeScript can't narrow the template map by a generic job name.
    const template = this.templates[name] as Type<Mailable<object>>;
    return toResult(
      await this.mailer.send(template, {
        to,
        data,
        ...(fromName ? { from: { name: fromName, address: this.fromAddress } } : {}),
        ...(replyTo ? { replyTo } : {}),
        ...delivery(context),
      }),
    );
  }
}

const delivery = ({ job, signal }: JobContext) => ({
  signal,
  ...(job.id ? { idempotencyKey: job.id } : {}),
});

const toResult = ({ providerMessageId }: MailSendResult): MailJobResult => ({
  providerMessageId: providerMessageId ?? null,
});

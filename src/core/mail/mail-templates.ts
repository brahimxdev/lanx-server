import { Inject, type Type } from "@nestjs/common";
import type { Mailable } from "@nestjs/mail";
import type { JobData, JobName } from "@/core/queues/index.js";
import type { MailQueue } from "./mail.queue.js";

export type MailTemplateData<Name extends JobName<MailQueue>> = Omit<
  JobData<MailQueue, Name>,
  "to" | "replyTo" | "fromName" | "attachments"
>;

// core can't import modules, so the worker root passes the templates to MailWorkerModule.forRoot.
export type MailTemplates = {
  [Name in JobName<MailQueue>]: Type<Mailable<MailTemplateData<Name>>>;
};

export const MAIL_TEMPLATES = Symbol("MAIL_TEMPLATES");

export const InjectMailTemplates = () => Inject(MAIL_TEMPLATES);

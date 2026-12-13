import { Inject, type Type } from "@nestjs/common";
import type { Mailable } from "@nestjs/mail";
import type { JobData, JobName } from "@/core/queues/index.js";
import type { MailQueue } from "./mail.queue.js";

/** What a template renders for a mail job: the job's payload without the recipient. */
export type MailTemplateData<Name extends JobName<MailQueue>> = Omit<
  JobData<MailQueue, Name>,
  "to"
>;

/**
 * The template class for each mail job. Templates live with the feature that sends them
 * (`modules/<m>/templates/`) and `core` can't import modules, so the worker root passes them
 * to `MailWorkerModule.forRoot({ templates })`.
 */
export type MailTemplates = {
  [Name in JobName<MailQueue>]: Type<Mailable<MailTemplateData<Name>>>;
};

export const MAIL_TEMPLATES = Symbol("MAIL_TEMPLATES");

export const InjectMailTemplates = () => Inject(MAIL_TEMPLATES);

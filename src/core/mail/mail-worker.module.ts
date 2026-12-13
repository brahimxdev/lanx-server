import { type DynamicModule, Module } from "@nestjs/common";
import { LogMailTransport, MailModule, type MailTransport, ResendTransport } from "@nestjs/mail";
import { emailConfig, type EmailConfig } from "@/config/index.js";
import { QueueModule } from "@/core/queues/index.js";
import { MAIL_TEMPLATES, type MailTemplates } from "./mail-templates.js";
import { mailQueue } from "./mail.queue.js";
import { MailProcessor } from "./mail.processor.js";

const createTransport = ({ transport, apiKey }: EmailConfig): MailTransport => {
  if (transport === "log") return new LogMailTransport();
  if (!apiKey) throw new Error('RESEND_API_KEY is required when MAIL_TRANSPORT is "resend"');
  return new ResendTransport({ apiKey });
};

export interface MailWorkerModuleOptions {
  /** The template class for each mail job, from the modules that own them. */
  templates: MailTemplates;
}

@Module({})
export class MailWorkerModule {
  static forRoot({ templates }: MailWorkerModuleOptions): DynamicModule {
    return {
      module: MailWorkerModule,
      imports: [
        QueueModule.register(mailQueue),
        MailModule.forRootAsync({
          inject: [emailConfig.KEY],
          useFactory: (email: EmailConfig) => ({
            transport: createTransport(email),
            from: email.from,
            retry: false,
          }),
        }),
      ],
      providers: [
        MailProcessor,
        { provide: MAIL_TEMPLATES, useValue: templates },
        ...Object.values(templates),
      ],
    };
  }
}

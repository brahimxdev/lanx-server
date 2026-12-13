import { Test } from "@nestjs/testing";
import { InMemoryMailTransport, MailModule, MailSmtpError, MailTransport } from "@nestjs/mail";
import { type Job, UnrecoverableError } from "bullmq";
import { CompletedJobs } from "@/core/queues/completed-jobs.js";
import { WelcomeMail } from "@/modules/users/templates/welcome.mail.js";
import { MAIL_TEMPLATES, type MailTemplates } from "./mail-templates.js";
import { MailProcessor } from "./mail.processor.js";
import { vi, describe, it, expect } from "vitest";

const setup = async () => {
  const mailbox = new InMemoryMailTransport();
  const moduleRef = await Test.createTestingModule({
    imports: [
      MailModule.forRoot({
        transport: InMemoryMailTransport,
        from: "hello@mail.brahimx.dev",
        retry: false,
      }),
    ],
    providers: [
      MailProcessor,
      WelcomeMail,
      {
        provide: MAIL_TEMPLATES,
        useValue: { "send-welcome": WelcomeMail } satisfies MailTemplates,
      },
      {
        provide: CompletedJobs,
        useValue: {
          has: vi.fn().mockResolvedValue(false),
          mark: vi.fn().mockResolvedValue(undefined),
        },
      },
    ],
  })
    .overrideProvider(MailTransport)
    .useValue(mailbox)
    .compile();

  return { processor: moduleRef.get(MailProcessor), mailbox };
};

const welcomeJob = {
  id: "send-welcome-user-1",
  name: "send-welcome",
  data: { to: " ibrahimyusuf1304@gmail.com ", name: "Ibrahim" },
};

describe("MailProcessor", () => {
  it("sends the welcome mail to the normalized address", async () => {
    const { processor, mailbox } = await setup();

    await processor.process(welcomeJob as unknown as Job);

    const sent = mailbox.assertSent({ to: "ibrahimyusuf1304@gmail.com", mail: WelcomeMail });
    console.log(sent.raw);
  });

  it("derives the message id from the job id, so a redelivery is the same message to the provider", async () => {
    const { processor, mailbox } = await setup();

    await processor.process(welcomeJob as unknown as Job);
    await processor.process(welcomeJob as unknown as Job);

    const [first, second] = mailbox.mails;
    expect(first?.messageId).toBe(second?.messageId);
  });

  it("fails a permanent mail error without retrying", async () => {
    const { processor, mailbox } = await setup();
    mailbox.failNext(new MailSmtpError("RCPT TO", { code: 550, text: "User unknown" }));

    await expect(processor.process(welcomeJob as unknown as Job)).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
  });

  it("leaves a transient mail error for BullMQ to retry", async () => {
    const { processor, mailbox } = await setup();
    mailbox.failNext(new MailSmtpError("DATA", { code: 451, text: "Try again later" }));

    await expect(processor.process(welcomeJob as unknown as Job)).rejects.not.toBeInstanceOf(
      UnrecoverableError,
    );
  });
});

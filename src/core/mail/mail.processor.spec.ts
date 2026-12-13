import { Test } from "@nestjs/testing";
import { InMemoryMailTransport, MailModule, MailSmtpError, MailTransport } from "@nestjs/mail";
import { type Job, UnrecoverableError } from "bullmq";
import { CompletedJobs } from "@/core/queues/completed-jobs.js";
import { authConfig } from "@/config/index.js";
import { AccountExistsMail } from "@/modules/auth/templates/account-exists.mail.js";
import { PasswordResetMail } from "@/modules/auth/templates/password-reset.mail.js";
import { VerifyEmailMail } from "@/modules/auth/templates/verify-email.mail.js";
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
      AccountExistsMail,
      VerifyEmailMail,
      PasswordResetMail,
      {
        provide: authConfig.KEY,
        useValue: {
          frontEndUrls: {
            signIn: "https://lanx.example/sign-in",
            forgotPassword: "https://lanx.example/forgot-password",
          },
        },
      },
      {
        provide: MAIL_TEMPLATES,
        useValue: {
          "send-welcome": WelcomeMail,
          "send-account-exists": AccountExistsMail,
          "send-verify-email": VerifyEmailMail,
          "send-password-reset": PasswordResetMail,
        } satisfies MailTemplates,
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

    mailbox.assertSent({ to: "ibrahimyusuf1304@gmail.com", mail: WelcomeMail });
  });

  it("sends the account-exists mail with the sign-in and reset links", async () => {
    const { processor, mailbox } = await setup();
    const job = {
      id: "send-account-exists-user-1-2026121310",
      name: "send-account-exists",
      data: { to: "Ada@Example.com" },
    };

    await processor.process(job as unknown as Job);

    const sent = mailbox.assertSent({ to: "ada@example.com", mail: AccountExistsMail });
    expect(sent.links).toEqual([
      "https://lanx.example/sign-in",
      "https://lanx.example/forgot-password",
    ]);
  });

  it("sends the verify-email mail with the link", async () => {
    const { processor, mailbox } = await setup();
    const url = "https://lanx.example/verify-email?token=abc";
    const job = {
      id: "send-verify-email-0123456789abcdef0123456789abcdef",
      name: "send-verify-email",
      data: { to: "Ada@Example.com", name: "Ada", url },
    };

    await processor.process(job as unknown as Job);

    const sent = mailbox.assertSent({ to: "ada@example.com", mail: VerifyEmailMail });
    expect(sent.links).toEqual([url]);
  });

  it("sends the password-reset mail with the link", async () => {
    const { processor, mailbox } = await setup();
    const url = "https://lanx.example/reset-password?token=abc";
    const job = {
      id: "send-password-reset-0123456789abcdef0123456789abcdef",
      name: "send-password-reset",
      data: { to: "Ada@Example.com", url },
    };

    await processor.process(job as unknown as Job);

    const sent = mailbox.assertSent({ to: "ada@example.com", mail: PasswordResetMail });
    expect(sent.links).toEqual([url]);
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

import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { Test } from "@nestjs/testing";
import { InMemoryMailTransport, MailModule, MailSmtpError, MailTransport } from "@nestjs/mail";
import { type Job, UnrecoverableError } from "bullmq";
import { CompletedJobs } from "@/core/queues/completed-jobs.js";
import { authConfig, emailConfig } from "@/config/index.js";
import { AccountExistsMail } from "@/modules/auth/templates/account-exists.mail.js";
import { PasswordResetMail } from "@/modules/auth/templates/password-reset.mail.js";
import { VerifyEmailMail } from "@/modules/auth/templates/verify-email.mail.js";
import { ContractSentMail } from "@/modules/contracts/templates/contract-sent.mail.js";
import { ContractSignedMail } from "@/modules/contracts/templates/contract-signed.mail.js";
import { InvoiceDraftedMail } from "@/modules/invoices/templates/invoice-drafted.mail.js";
import { InvoiceSentMail } from "@/modules/invoices/templates/invoice-sent.mail.js";
import { ProposalAcceptedMail } from "@/modules/proposals/templates/proposal-accepted.mail.js";
import { ProposalDeclinedMail } from "@/modules/proposals/templates/proposal-declined.mail.js";
import { ProposalSentMail } from "@/modules/proposals/templates/proposal-sent.mail.js";
import { WelcomeMail } from "@/modules/users/templates/welcome.mail.js";
import {
  MAIL_ATTACHMENT_LOADER,
  type MailAttachmentLoader,
  MailAttachmentNotFoundError,
} from "./mail-attachments.js";
import { MAIL_TEMPLATES, type MailTemplates } from "./mail-templates.js";
import { mailQueue } from "./mail.queue.js";
import { MailProcessor } from "./mail.processor.js";
import { vi, describe, it, expect } from "vitest";

const FROM = "hello@mail.brahimx.dev";

const setup = async ({ loader }: { loader?: MailAttachmentLoader } = {}) => {
  const mailbox = new InMemoryMailTransport();
  const moduleRef = await Test.createTestingModule({
    imports: [
      MailModule.forRoot({
        transport: InMemoryMailTransport,
        from: { name: "Lanx", address: FROM },
        retry: false,
      }),
    ],
    providers: [
      MailProcessor,
      WelcomeMail,
      AccountExistsMail,
      VerifyEmailMail,
      PasswordResetMail,
      ProposalSentMail,
      ProposalAcceptedMail,
      ProposalDeclinedMail,
      ContractSentMail,
      ContractSignedMail,
      { provide: emailConfig.KEY, useValue: { from: { name: "Lanx", address: FROM } } },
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
          "send-proposal": ProposalSentMail,
          "send-proposal-accepted": ProposalAcceptedMail,
          "send-proposal-declined": ProposalDeclinedMail,
          "send-contract": ContractSentMail,
          "send-contract-signed": ContractSignedMail,
          "send-invoice": InvoiceSentMail,
          "send-invoice-drafted": InvoiceDraftedMail,
        } satisfies MailTemplates,
      },
      {
        provide: CompletedJobs,
        useValue: {
          has: vi.fn().mockResolvedValue(false),
          mark: vi.fn().mockResolvedValue(undefined),
        },
      },
      ...(loader ? [{ provide: MAIL_ATTACHMENT_LOADER, useValue: loader }] : []),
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

  it("sends the verify-email mail with the link and the code", async () => {
    const { processor, mailbox } = await setup();
    const url = "https://lanx.example/verify-email?token=abc";
    const job = {
      id: "send-verify-email-0123456789abcdef0123456789abcdef",
      name: "send-verify-email",
      data: { to: "Ada@Example.com", name: "Ada", url, code: "042137" },
    };

    await processor.process(job as unknown as Job);

    const sent = mailbox.assertSent({ to: "ada@example.com", mail: VerifyEmailMail });
    expect(sent.links).toEqual([url]);
    expect(sent.html).toContain("042137");
  });

  it("sends the password-reset mail with the link and the code", async () => {
    const { processor, mailbox } = await setup();
    const url = "https://lanx.example/reset-password?token=abc";
    const job = {
      id: "send-password-reset-0123456789abcdef0123456789abcdef",
      name: "send-password-reset",
      data: { to: "Ada@Example.com", url, code: "042137" },
    };

    await processor.process(job as unknown as Job);

    const sent = mailbox.assertSent({ to: "ada@example.com", mail: PasswordResetMail });
    expect(sent.links).toEqual([url]);
    expect(sent.html).toContain("042137");
  });

  it("sends a built job from the default sender with no Reply-To", async () => {
    const { processor, mailbox } = await setup();

    await processor.process(welcomeJob as unknown as Job);

    const sent = mailbox.assertSent({ mail: WelcomeMail });
    expect(sent.from).toEqual({ name: "Lanx", address: FROM });
    expect(sent.message.replyTo).toEqual([]);
  });

  it("sends a proposal from the business's display name with Reply-To the freelancer", async () => {
    const { processor, mailbox } = await setup();
    const url = "https://app.lanx.example/p/proposals/abc";
    const job = {
      id: "send-proposal-0193f3c2-r1",
      name: "send-proposal",
      data: {
        to: "client@example.com",
        fromName: "Acme Studio via Lanx",
        replyTo: "Owner@Example.com",
        businessName: "Acme Studio",
        title: "Website redesign",
        number: "PRO-0001",
        total: "$1,200.00",
        validUntil: null,
        url,
      },
    };

    await processor.process(job as unknown as Job);

    const sent = mailbox.assertSent({ to: "client@example.com", mail: ProposalSentMail });
    expect(sent.from).toEqual({ name: "Acme Studio via Lanx", address: FROM });
    expect(sent.message.replyTo).toEqual([{ address: "owner@example.com" }]);
    expect(sent.subject).toBe("Acme Studio sent you a proposal: Website redesign");
    expect(sent.links).toEqual([url]);
  });

  it("sends a contract from the business's display name with Reply-To the owner", async () => {
    const { processor, mailbox } = await setup();
    const url = "https://app.lanx.example/p/contracts/abc";
    const job = {
      id: "send-contract-0193f3c2-r1",
      name: "send-contract",
      data: {
        to: "client@example.com",
        fromName: "Acme Studio via Lanx",
        replyTo: "Owner@Example.com",
        businessName: "Acme Studio",
        ownerName: "Sam Owner",
        number: "CON-0001",
        title: "Brand refresh",
        totalAmount: 120000,
        currency: "EUR",
        url,
      },
    };

    await processor.process(job as unknown as Job);

    const sent = mailbox.assertSent({ to: "client@example.com", mail: ContractSentMail });
    expect(sent.from).toEqual({ name: "Acme Studio via Lanx", address: FROM });
    expect(sent.message.replyTo).toEqual([{ address: "owner@example.com" }]);
    expect(sent.subject).toBe("Acme Studio sent you a contract to sign: Brand refresh");
    expect(sent.html).toContain("€1,200.00");
    expect(sent.links).toEqual([url]);
  });

  it("sends the signed contract with its PDF attached", async () => {
    const pdf = Buffer.from("%PDF-1.7 signed contract");
    const fileId = randomUUID();
    const loader = { open: vi.fn(async () => Readable.from([pdf])) };
    const { processor, mailbox } = await setup({ loader });
    const url = "https://app.lanx.example/contracts/0193f3c2";
    const job = {
      id: "send-contract-signed-0193f3c2-owner",
      name: "send-contract-signed",
      data: {
        to: "owner@example.com",
        recipient: "owner",
        number: "CON-0001",
        title: "Brand refresh",
        clientName: "Globex",
        signedByName: "Chidi Client",
        signedAt: "2026-12-17T09:30:00.000Z",
        timezone: "Africa/Lagos",
        url,
        attachments: [{ fileId, fileName: "CON-0001-signed.pdf" }],
      },
    };

    await processor.process(job as unknown as Job);

    const sent = mailbox.assertSent({ to: "owner@example.com", mail: ContractSignedMail });
    expect(sent.subject).toBe("CON-0001 — Brand refresh is signed");
    expect(sent.links).toEqual([url]);
    expect(loader.open).toHaveBeenCalledWith(fileId);
    expect(sent.attachment("CON-0001-signed.pdf")).toMatchObject({
      content: pdf,
      contentType: "application/pdf",
    });
  });

  it.each([
    [
      "send-proposal-accepted",
      ProposalAcceptedMail,
      {
        clientName: "Globex",
        title: "Website redesign",
        number: "PRO-0001",
        acceptedByName: "Hank Scorpio",
        acceptedAt: "15 December 2026 at 10:00 (Europe/London)",
        total: "$1,200.00",
      },
    ],
    [
      "send-proposal-declined",
      ProposalDeclinedMail,
      { clientName: "Globex", title: "Website redesign", number: "PRO-0001", reason: null },
    ],
  ])("sends %s to the owner from the default sender", async (name, mail, data) => {
    const { processor, mailbox } = await setup();
    const url = "https://app.lanx.example/proposals/0193f3c2";

    await processor.process({
      id: `${name}-0193f3c2`,
      name,
      data: { to: "owner@example.com", ...data, url },
    } as unknown as Job);

    const sent = mailbox.assertSent({ to: "owner@example.com", mail });
    expect(sent.from).toEqual({ name: "Lanx", address: FROM });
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

  describe("attachments", () => {
    const pdf = Buffer.from("%PDF-1.7 signed contract");
    const fileId = randomUUID();

    const fakeLoader = (files: Record<string, Buffer>) => ({
      open: vi.fn(async (id: string) => {
        const bytes = files[id];
        if (!bytes) throw new MailAttachmentNotFoundError(id);
        return Readable.from([bytes]);
      }),
    });

    const withAttachments = (attachments: unknown) =>
      ({ ...welcomeJob, data: { ...welcomeJob.data, attachments } }) as unknown as Job;

    it("sends each attachment as a PDF under its file name", async () => {
      const loader = fakeLoader({ [fileId]: pdf });
      const { processor, mailbox } = await setup({ loader });

      await processor.process(withAttachments([{ fileId, fileName: "CON-0001-signed.pdf" }]));

      const sent = mailbox.assertSent({ mail: WelcomeMail });
      expect(sent.attachments).toHaveLength(1);
      expect(sent.attachment("CON-0001-signed.pdf")).toMatchObject({
        content: pdf,
        contentType: "application/pdf",
        disposition: "attachment",
      });
      expect(loader.open).toHaveBeenCalledWith(fileId);
    });

    it("leaves the loader untouched when the job has no attachments", async () => {
      const loader = fakeLoader({});
      const { processor, mailbox } = await setup({ loader });

      await processor.process(welcomeJob as unknown as Job);

      expect(mailbox.assertSent({ mail: WelcomeMail }).attachments).toEqual([]);
      expect(loader.open).not.toHaveBeenCalled();
    });

    it("fails an unknown file permanently without sending", async () => {
      const { processor, mailbox } = await setup({ loader: fakeLoader({}) });

      await expect(
        processor.process(withAttachments([{ fileId, fileName: "CON-0001-signed.pdf" }])),
      ).rejects.toBeInstanceOf(UnrecoverableError);
      expect(mailbox.mails).toEqual([]);
    });

    it("closes the files it opened when a later one is missing", async () => {
      const opened = Readable.from([pdf]);
      const loader = {
        open: vi
          .fn()
          .mockResolvedValueOnce(opened)
          .mockRejectedValueOnce(new MailAttachmentNotFoundError(fileId)),
      };
      const { processor } = await setup({ loader });

      await expect(
        processor.process(
          withAttachments([
            { fileId: randomUUID(), fileName: "a.pdf" },
            { fileId, fileName: "b.pdf" },
          ]),
        ),
      ).rejects.toBeInstanceOf(UnrecoverableError);
      expect(opened.destroyed).toBe(true);
    });

    it("leaves any other loader error for BullMQ to retry", async () => {
      const loader = { open: vi.fn().mockRejectedValue(new Error("R2 unreachable")) };
      const { processor } = await setup({ loader });

      await expect(
        processor.process(withAttachments([{ fileId, fileName: "CON-0001-signed.pdf" }])),
      ).rejects.not.toBeInstanceOf(UnrecoverableError);
    });

    it("fails permanently when the worker has no attachment loader", async () => {
      const { processor, mailbox } = await setup();

      await expect(
        processor.process(withAttachments([{ fileId, fileName: "CON-0001-signed.pdf" }])),
      ).rejects.toBeInstanceOf(UnrecoverableError);
      expect(mailbox.mails).toEqual([]);
    });

    it.each([
      [
        "more than 3 attachments",
        Array.from({ length: 4 }, (_, i) => ({ fileId: randomUUID(), fileName: `${i}.pdf` })),
      ],
      ["an empty file name", [{ fileId: randomUUID(), fileName: "  " }]],
      ["a file id that isn't a uuid", [{ fileId: "123", fileName: "a.pdf" }]],
      ["an unknown field", [{ fileId: randomUUID(), fileName: "a.pdf", path: "/etc/passwd" }]],
    ])("rejects job data with %s", (_, attachments) => {
      const result = mailQueue.jobs["send-welcome"].safeParse({
        to: "ada@example.com",
        name: "Ada",
        attachments,
      });
      expect(result.success).toBe(false);
    });
  });
});

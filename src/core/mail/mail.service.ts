import { createHash } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import { InjectProducer, JobAlreadyFailedError, type QueueProducer } from "@/core/queues/index.js";
import { mailQueue, type MailQueue } from "./mail.queue.js";

export interface WelcomeMailRequest {
  userId: string;
  to: string;
  name: string;
}

export interface AccountExistsMailRequest {
  userId: string;
  to: string;
  // The mail goes at most once per account per UTC hour.
  now: Date;
}

export interface VerifyEmailMailRequest {
  to: string;
  name: string;
  // Token included. Never logged.
  url: string;
  code: string;
}

export interface PasswordResetMailRequest {
  to: string;
  // Token included. Never logged.
  url: string;
  code: string;
}

// A stranger can trigger these jobs: removed once done, kept briefly on failure (TRD §7).
const SHORT_LIVED_JOB = { removeOnComplete: true, removeOnFail: { age: 60 * 60 } } as const;

// Keyed without the token in the job id (TRD §7).
const linkKey = (url: string): string =>
  createHash("sha256").update(url).digest("hex").slice(0, 32);

const utcHourKey = (at: Date): string => at.toISOString().slice(0, 13).replace(/[-T]/g, "");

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

  async sendAccountExists({ userId, to, now }: AccountExistsMailRequest): Promise<void> {
    try {
      await this.producer.enqueue(
        "send-account-exists",
        { to },
        { idempotencyKey: `${userId}-${utcHourKey(now)}`, ...SHORT_LIVED_JOB },
      );
    } catch (err) {
      if (!(err instanceof JobAlreadyFailedError)) throw err;
      this.logger.warn(`Account-exists mail for user ${userId} failed before; not sending again`);
    }
  }

  // Each link is its own job, so a resend always sends.
  async sendVerifyEmail({ to, name, url, code }: VerifyEmailMailRequest): Promise<void> {
    await this.producer.enqueue(
      "send-verify-email",
      { to, name, url, code },
      { idempotencyKey: linkKey(url), ...SHORT_LIVED_JOB },
    );
  }

  async sendPasswordReset({ to, url, code }: PasswordResetMailRequest): Promise<void> {
    await this.producer.enqueue(
      "send-password-reset",
      { to, url, code },
      { idempotencyKey: linkKey(url), ...SHORT_LIVED_JOB },
    );
  }
}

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
  /** When the sign-up happened: the mail goes at most once per account per UTC hour. */
  now: Date;
}

export interface VerifyEmailMailRequest {
  to: string;
  name: string;
  /** The verification link, token included. Never logged. */
  url: string;
}

export interface PasswordResetMailRequest {
  to: string;
  /** The reset link, token included. Never logged. */
  url: string;
}

/**
 * Jobs whose data a stranger can trigger: removed once done, and kept briefly on failure
 * (TRD §7). `CompletedJobs` still blocks a rerun by jobId.
 */
const SHORT_LIVED_JOB = { removeOnComplete: true, removeOnFail: { age: 60 * 60 } } as const;

/** Keys a link's mail without putting the token in the job id: one job per link (TRD §7). */
const linkKey = (url: string): string =>
  createHash("sha256").update(url).digest("hex").slice(0, 32);

/** `yyyyMMddHH` in UTC. */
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

  /** Tells an account's owner someone tried to sign up with their email. */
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

  /** The email verification link. Each link is its own job, so a resend always sends. */
  async sendVerifyEmail({ to, name, url }: VerifyEmailMailRequest): Promise<void> {
    await this.producer.enqueue(
      "send-verify-email",
      { to, name, url },
      { idempotencyKey: linkKey(url), ...SHORT_LIVED_JOB },
    );
  }

  /** The password reset link. One job per link, keyed without the token (TRD §7). */
  async sendPasswordReset({ to, url }: PasswordResetMailRequest): Promise<void> {
    await this.producer.enqueue(
      "send-password-reset",
      { to, url },
      { idempotencyKey: linkKey(url), ...SHORT_LIVED_JOB },
    );
  }
}

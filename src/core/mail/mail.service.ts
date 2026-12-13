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

/**
 * Jobs whose data a stranger can trigger: removed once done, and kept briefly on failure
 * (TRD §7). `CompletedJobs` still blocks a rerun by jobId.
 */
const SHORT_LIVED_JOB = { removeOnComplete: true, removeOnFail: { age: 60 * 60 } } as const;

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
}

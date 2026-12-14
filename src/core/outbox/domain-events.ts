import { Injectable, Optional } from "@nestjs/common";
import { TracerService } from "@nestjs/observe";
import { type Duration, Outbox } from "@nestjs/outbox";
import type { Transaction } from "@/core/database/database.types.js";
import type { TopicDefinition, TopicInput } from "./topic-definition.js";

export const TRACE_ID_HEADER = "traceId";

export interface DomainEvent<T extends TopicDefinition> {
  readonly key: string;
  readonly payload: TopicInput<T>;
  readonly delay?: Duration;
}

@Injectable()
export class DomainEvents {
  constructor(
    private readonly outbox: Outbox<Transaction>,
    // Absent where a test module leaves NestJS Observe out.
    @Optional() private readonly tracer?: TracerService,
  ) {}

  async add<T extends TopicDefinition>(
    tx: Transaction,
    topic: T,
    { key, payload, delay }: DomainEvent<T>,
  ): Promise<void> {
    await this.outbox.add(tx, {
      topic: topic.name,
      key,
      payload: topic.payload.parse(payload),
      ...this.traceHeaders(),
      ...(delay === undefined ? {} : { delay }),
    });
  }

  private traceHeaders(): { headers?: Record<string, string> } {
    const traceId = this.tracer?.currentTraceId();
    return traceId ? { headers: { [TRACE_ID_HEADER]: traceId } } : {};
  }
}

export const traceIdOf = (message: { headers?: Record<string, string> }): string | undefined =>
  message.headers?.[TRACE_ID_HEADER];

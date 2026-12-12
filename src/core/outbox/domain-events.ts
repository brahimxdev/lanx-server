import { Injectable } from "@nestjs/common";
import { type Duration, Outbox } from "@nestjs/outbox";
import type { Transaction } from "@/core/database/database.types.js";
import type { TopicDefinition, TopicInput } from "./topic-definition.js";

export interface DomainEvent<T extends TopicDefinition> {
  readonly key: string;
  readonly payload: TopicInput<T>;
  readonly delay?: Duration;
}

@Injectable()
export class DomainEvents {
  constructor(private readonly outbox: Outbox<Transaction>) {}

  async add<T extends TopicDefinition>(
    tx: Transaction,
    topic: T,
    { key, payload, delay }: DomainEvent<T>,
  ): Promise<void> {
    await this.outbox.add(tx, {
      topic: topic.name,
      key,
      payload: topic.payload.parse(payload),
      ...(delay === undefined ? {} : { delay }),
    });
  }
}

import { NonRetryableMessageError } from "@nestjs/outbox";
import { z } from "zod";

export interface TopicDefinition<
  TName extends string = string,
  TPayload extends z.ZodType = z.ZodType,
> {
  readonly name: TName;
  readonly payload: TPayload;
}

/** `<entity>.<past-tense-verb>`, e.g. `file.uploaded`, `contract.signed`. */
const TOPIC_NAME = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/;

export const defineTopic = <const TName extends string, const TPayload extends z.ZodType>(
  definition: TopicDefinition<TName, TPayload>,
): TopicDefinition<TName, TPayload> => {
  if (!TOPIC_NAME.test(definition.name)) {
    throw new Error(`Invalid topic name "${definition.name}": use "<entity>.<past-tense-verb>"`);
  }
  return definition;
};

export type TopicInput<T extends TopicDefinition> = z.input<T["payload"]>;

export type TopicPayload<T extends TopicDefinition> = z.output<T["payload"]>;

export const parseTopicPayload = <T extends TopicDefinition>(
  topic: T,
  payload: unknown,
): TopicPayload<T> => {
  const parsed = topic.payload.safeParse(payload);
  if (!parsed.success) {
    throw new NonRetryableMessageError(
      `Invalid payload for topic "${topic.name}": ${z.prettifyError(parsed.error)}`,
      { cause: parsed.error },
    );
  }
  return parsed.data as TopicPayload<T>;
};

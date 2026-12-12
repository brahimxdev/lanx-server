import { NonRetryableMessageError, type Outbox } from "@nestjs/outbox";
import { z, ZodError } from "zod";
import type { Transaction } from "@/core/database/database.types.js";
import { DomainEvents } from "../domain-events.js";
import { defineTopic, parseTopicPayload } from "../topic-definition.js";

const thingCreated = defineTopic({
  name: "thing.created",
  payload: z.object({ thingId: z.uuid(), at: z.coerce.date() }),
});

const thingId = "019b0000-0000-7000-8000-000000000001";
const at = "2026-01-01T00:00:00.000Z";
const tx = {} as Transaction;

const setup = () => {
  const outbox = { add: vi.fn().mockResolvedValue(undefined) };
  const events = new DomainEvents(outbox as unknown as Outbox<Transaction>);
  return { outbox, events };
};

describe("defineTopic", () => {
  it.each(["file.uploaded", "contract.signed", "payment-intent.succeeded"])(
    "accepts %j",
    (name) => {
      expect(defineTopic({ name, payload: z.object({}) }).name).toBe(name);
    },
  );

  it.each(["uploaded", "File.Uploaded", "file.uploaded.again", "file_uploaded", "file."])(
    "rejects %j",
    (name) => {
      expect(() => defineTopic({ name, payload: z.object({}) })).toThrow(/Invalid topic name/);
    },
  );
});

describe("parseTopicPayload", () => {
  it("returns the parsed payload", () => {
    expect(parseTopicPayload(thingCreated, { thingId, at })).toEqual({ thingId, at: new Date(at) });
  });

  it("dead-letters a payload that doesn't match instead of retrying it", () => {
    expect(() => parseTopicPayload(thingCreated, { thingId: "nope" })).toThrow(
      NonRetryableMessageError,
    );
  });
});

describe("DomainEvents", () => {
  it("writes the parsed payload through the caller's transaction", async () => {
    const { outbox, events } = setup();

    await events.add(tx, thingCreated, { key: thingId, payload: { thingId, at } });

    expect(outbox.add).toHaveBeenCalledWith(tx, {
      topic: "thing.created",
      key: thingId,
      payload: { thingId, at: new Date(at) },
    });
  });

  it("passes a delay through", async () => {
    const { outbox, events } = setup();

    await events.add(tx, thingCreated, { key: thingId, payload: { thingId, at }, delay: "10m" });

    expect(outbox.add).toHaveBeenCalledWith(tx, expect.objectContaining({ delay: "10m" }));
  });

  it("rejects an invalid payload before writing anything", async () => {
    const { outbox, events } = setup();

    await expect(
      events.add(tx, thingCreated, { key: thingId, payload: { thingId: "nope" } as never }),
    ).rejects.toBeInstanceOf(ZodError);
    expect(outbox.add).not.toHaveBeenCalled();
  });
});

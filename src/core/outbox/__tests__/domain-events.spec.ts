import type { Outbox } from "@nestjs/outbox";
import type { TracerService } from "@nestjs/observe";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { Transaction } from "@/core/database/database.types.js";
import { DomainEvents, TRACE_ID_HEADER, traceIdOf } from "../domain-events.js";
import { defineTopic } from "../topic-definition.js";

const pinged = defineTopic({ name: "test.pinged", payload: z.object({ id: z.string() }) });
const tx = {} as Transaction;

const setup = (traceId?: string | null) => {
  const outbox = { add: vi.fn().mockResolvedValue(undefined) };
  const tracer =
    traceId === undefined ? undefined : ({ currentTraceId: () => traceId } as TracerService);
  const events = new DomainEvents(outbox as unknown as Outbox<Transaction>, tracer);
  return { events, outbox };
};

describe("DomainEvents", () => {
  it("stamps the current trace into the message headers", async () => {
    const { events, outbox } = setup("trace-1");

    await events.add(tx, pinged, { key: "k", payload: { id: "1" } });

    expect(outbox.add).toHaveBeenCalledWith(tx, {
      topic: "test.pinged",
      key: "k",
      payload: { id: "1" },
      headers: { [TRACE_ID_HEADER]: "trace-1" },
    });
  });

  it.each([
    ["outside a trace", null],
    ["without NestJS Observe", undefined],
  ])("adds no headers %s", async (_, traceId) => {
    const { events, outbox } = setup(traceId);

    await events.add(tx, pinged, { key: "k", payload: { id: "1" } });

    expect(outbox.add.mock.calls[0]?.[1]).not.toHaveProperty("headers");
  });

  it("reads the trace back from a message", () => {
    expect(traceIdOf({ headers: { [TRACE_ID_HEADER]: "trace-1" } })).toBe("trace-1");
    expect(traceIdOf({ headers: {} })).toBeUndefined();
  });
});

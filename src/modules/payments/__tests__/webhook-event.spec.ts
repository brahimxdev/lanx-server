import { jobFor, WEBHOOK_EVENT_TYPES } from "../domain/webhook-event.js";

const DATA = { charge_id: "ch_1", checkout_id: "cs_1", dispute_id: "dp_1" };

const event = (overrides: Record<string, unknown> = {}) => ({
  id: "evt_1",
  type: "collection.succeeded",
  account: "acct_1",
  data: DATA,
  ...overrides,
});

const OBJECT_IDS: [string, string][] = [
  ["collection.succeeded", "ch_1"],
  ["collection.underpaid", "ch_1"],
  ["collection.failed", "ch_1"],
  ["refund.created", "ch_1"],
  ["refund.paid", "ch_1"],
  ["refund.failed", "ch_1"],
  ["checkout.completed", "cs_1"],
  ["checkout.expired", "cs_1"],
  ["dispute.created", "dp_1"],
  ["dispute.updated", "dp_1"],
  ["dispute.won", "dp_1"],
  ["dispute.lost", "dp_1"],
  ["account.updated", "acct_1"],
  ["capability.updated", "acct_1"],
];

describe("jobFor", () => {
  it("covers every event type", () => {
    expect(OBJECT_IDS.map(([type]) => type)).toEqual([...WEBHOOK_EVENT_TYPES]);
  });

  it.each(OBJECT_IDS)("maps %s to object %s", (type, objectId) => {
    expect(jobFor(event({ type }))).toEqual({
      eventId: "evt_1",
      type,
      accountId: "acct_1",
      objectId,
    });
  });

  it("ignores unknown fields", () => {
    expect(jobFor(event({ extra: true, data: { ...DATA, extra: 1 } }))).toEqual({
      eventId: "evt_1",
      type: "collection.succeeded",
      accountId: "acct_1",
      objectId: "ch_1",
    });
  });

  it("needs no data for an account event", () => {
    expect(jobFor(event({ type: "account.updated", data: undefined }))).not.toBeNull();
  });

  it.each(["payout.paid", "collection", "collection.unknown", "", undefined])(
    "returns null for the type %j",
    (type) => {
      expect(jobFor(event({ type }))).toBeNull();
    },
  );

  it.each(["collection.succeeded", "refund.paid", "checkout.completed", "dispute.lost"])(
    "returns null for %s without its object id",
    (type) => {
      expect(jobFor(event({ type, data: {} }))).toBeNull();
      expect(jobFor(event({ type, data: undefined }))).toBeNull();
    },
  );

  it.each([undefined, "", 42])("returns null for the account %j", (account) => {
    expect(jobFor(event({ account }))).toBeNull();
  });

  it.each([undefined, "", "evt:1", "evt 1", "e".repeat(201)])(
    "returns null for the event id %j",
    (id) => {
      expect(jobFor(event({ id }))).toBeNull();
    },
  );

  it.each([null, undefined, "text", []])("returns null for the body %j", (body) => {
    expect(jobFor(body)).toBeNull();
  });
});

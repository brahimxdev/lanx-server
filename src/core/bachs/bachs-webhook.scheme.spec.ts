import type { WebhookHeaders } from "@nestjs/webhooks";
import {
  bachsSignature,
  buildBachsEvent,
  nowSeconds,
  signedHeaders,
  TEST_WEBHOOK_SECRET,
} from "../../../test/helpers/bachs-webhook.js";
import { BachsWebhookScheme } from "./bachs-webhook.scheme.js";

const scheme = new BachsWebhookScheme();
const body = JSON.stringify(buildBachsEvent());

const verify = (headers: WebhookHeaders, secrets = [TEST_WEBHOOK_SECRET], rawBody = body) =>
  scheme.verify(
    { headers, rawBody: Buffer.from(rawBody) },
    secrets.map((secret) => scheme.key(secret)),
  );

describe("BachsWebhookScheme", () => {
  it("accepts X-Bachs-Signature-V2 and returns its timestamp", () => {
    const timestamp = nowSeconds();
    expect(verify(signedHeaders(body, { timestamp }))).toEqual({ valid: true, timestamp });
  });

  it("accepts the legacy timestamp and signature headers", () => {
    const timestamp = nowSeconds();
    const headers = {
      "x-bachs-timestamp": String(timestamp),
      "x-bachs-signature": bachsSignature(body, { timestamp }),
    };
    expect(verify(headers)).toEqual({ valid: true, timestamp });
  });

  it.each([0, 1])("accepts either of two v1 values during rotation (ours at %i)", (position) => {
    const timestamp = nowSeconds();
    const values = [bachsSignature(body, { secret: "whsec_other", timestamp })];
    values.splice(position, 0, bachsSignature(body, { timestamp }));
    const header = `t=${timestamp}, ${values.map((value) => `v1=${value}`).join(", ")}`;
    expect(verify({ "x-bachs-signature-v2": header })).toEqual({ valid: true, timestamp });
  });

  it("tries every configured secret", () => {
    const headers = signedHeaders(body);
    expect(verify(headers, ["whsec_new", TEST_WEBHOOK_SECRET])).toMatchObject({ valid: true });
  });

  it.each([
    ["no headers", {}],
    ["a V2 header without a timestamp", { "x-bachs-signature-v2": "v1=abc" }],
    ["a timestamp that isn't a number", { "x-bachs-signature-v2": "t=soon,v1=abc" }],
  ])("refuses %s", (_case, headers) => {
    expect(verify(headers)).toMatchObject({ valid: false, reason: "missing-header" });
  });

  it.each([-310, 310])("refuses a timestamp %i s from now", (offset) => {
    const headers = signedHeaders(body, { timestamp: nowSeconds() + offset });
    expect(verify(headers)).toMatchObject({ valid: false, reason: "timestamp-out-of-tolerance" });
  });

  it("refuses a wrong secret and a changed body", () => {
    const refused = { valid: false, reason: "invalid-signature" };
    expect(verify(signedHeaders(body, { secret: "whsec_wrong" }))).toMatchObject(refused);
    expect(verify(signedHeaders(body), [TEST_WEBHOOK_SECRET], `${body} `)).toMatchObject(refused);
  });

  it("doesn't fall back to valid legacy headers when V2 doesn't match", () => {
    const timestamp = nowSeconds();
    const headers = {
      "x-bachs-signature-v2": `t=${timestamp},v1=${"0".repeat(64)}`,
      "x-bachs-timestamp": String(timestamp),
      "x-bachs-signature": bachsSignature(body, { timestamp }),
    };
    expect(verify(headers)).toMatchObject({ valid: false, reason: "invalid-signature" });
  });

  it("refuses a signed body that isn't an event envelope", () => {
    const other = JSON.stringify({ hello: "world" });
    expect(verify(signedHeaders(other), [TEST_WEBHOOK_SECRET], other)).toMatchObject({
      valid: false,
      reason: "invalid-signature",
    });
  });

  it("refuses an empty secret", () => {
    expect(() => scheme.key("")).toThrow(TypeError);
  });

  it("deduplicates on the payload's id", () => {
    expect(scheme.idFromPayload({ id: "evt_1" })).toBe("evt_1");
    expect(scheme.idFromPayload({ id: 1 })).toBeUndefined();
    expect(scheme.idFromPayload(null)).toBeUndefined();
  });
});

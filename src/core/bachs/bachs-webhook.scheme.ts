import { BachsWebhookError, webhooks } from "@bachs/sdk";
import {
  type WebhookHeaders,
  WebhookSignatureScheme,
  type WebhookSignatureCheck,
  type WebhookSignedRequest,
} from "@nestjs/webhooks";

export const BACHS_WEBHOOK_TOLERANCE_SECONDS = 300;

const signedTimestamp = (headers: WebhookHeaders): number | undefined => {
  const signature = headers["x-bachs-signature-v2"];
  const value =
    signature === undefined
      ? headers["x-bachs-timestamp"]
      : /(?:^|,)\s*t=(\d+)\s*(?:,|$)/.exec(String(signature))?.[1];
  return typeof value === "string" && /^\d+$/.test(value) ? Number(value) : undefined;
};

export class BachsWebhookScheme extends WebhookSignatureScheme {
  verify(
    { headers, rawBody }: WebhookSignedRequest,
    keys: readonly Buffer[],
  ): WebhookSignatureCheck {
    const timestamp = signedTimestamp(headers);
    if (timestamp === undefined) {
      return { valid: false, reason: "missing-header", detail: "no usable signed timestamp" };
    }
    if (Math.abs(Date.now() / 1000 - timestamp) > BACHS_WEBHOOK_TOLERANCE_SECONDS) {
      return {
        valid: false,
        reason: "timestamp-out-of-tolerance",
        detail: "the signed timestamp is too far from now",
      };
    }

    let detail = "no secret is configured";
    for (const key of keys) {
      try {
        webhooks.constructEvent(rawBody, headers, key.toString("utf8"), {
          toleranceSeconds: BACHS_WEBHOOK_TOLERANCE_SECONDS,
        });
        return { valid: true, timestamp };
      } catch (err) {
        if (!(err instanceof BachsWebhookError)) throw err;
        detail = err.message;
      }
    }
    return { valid: false, reason: "invalid-signature", detail };
  }

  override idFromPayload(payload: unknown): string | undefined {
    const id = (payload as { id?: unknown } | null | undefined)?.id;
    return typeof id === "string" ? id : undefined;
  }
}

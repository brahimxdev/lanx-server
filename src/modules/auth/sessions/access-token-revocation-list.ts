import { Logger, type OnApplicationShutdown } from "@nestjs/common";
import type { Redis } from "ioredis";
import { throttledWarn } from "@/core/observability/throttled-log.js";

export interface AccessTokenRevocationListOptions {
  readonly keyPrefix: string;
  readonly warnIntervalMs: number;
  readonly accessTokenTtlMs: number;
}

const FAIL_OPEN_MESSAGE = "Access-token revocation list unavailable, failing open";

// Keyed by session id; a key outlives every access token minted before it, then expires.
export class AccessTokenRevocationList implements OnApplicationShutdown {
  private readonly warn: (message: string, err?: unknown) => void;

  constructor(
    private readonly client: Redis,
    private readonly options: AccessTokenRevocationListOptions,
  ) {
    this.warn = throttledWarn(new Logger(AccessTokenRevocationList.name), options.warnIntervalMs);
    client.on("error", (err: unknown) => this.warn(FAIL_OPEN_MESSAGE, err));
  }

  async connect(): Promise<void> {
    try {
      await this.client.connect();
    } catch (err) {
      this.warn(FAIL_OPEN_MESSAGE, err);
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await this.client.quit().catch(() => undefined);
  }

  keyFor(sessionId: string): string {
    return `${this.options.keyPrefix}${sessionId}`;
  }

  async revokeSessions(sessionIds: readonly string[]): Promise<void> {
    if (sessionIds.length === 0) return;
    const pipeline = this.client.pipeline();
    for (const id of sessionIds) {
      pipeline.set(this.keyFor(id), "1", "PX", this.options.accessTokenTtlMs);
    }
    try {
      const results = (await pipeline.exec()) ?? [];
      const failed = results.find(([err]) => err);
      if (failed) throw failed[0];
    } catch (err) {
      this.warn(
        `Revoking ${sessionIds.length} session(s) in Redis failed; their access tokens live out their TTL`,
        err,
      );
    }
  }

  async isSessionRevoked(sessionId: string): Promise<boolean> {
    try {
      return (await this.client.exists(this.keyFor(sessionId))) === 1;
    } catch (err) {
      this.warn(FAIL_OPEN_MESSAGE, err);
      return false;
    }
  }
}

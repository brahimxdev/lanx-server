import type { OnApplicationShutdown } from "@nestjs/common";
import { Redis } from "ioredis";

/** How long one health ping may take, to connect or to answer. */
export const PROBE_TIMEOUT_MS = 1_000;

/**
 * A client of its own to one Redis, used only for health pings. It never queues a command
 * while disconnected, so a ping to an unreachable Redis fails at once; it keeps reconnecting in
 * the background, so the next ping succeeds as soon as Redis is back.
 */
export class RedisProbe implements OnApplicationShutdown {
  constructor(private readonly client: Redis) {
    // Reconnect errors are expected while Redis is down; the readiness body reports them.
    client.on("error", () => undefined);
  }

  static connect(url: string, name: string): RedisProbe {
    return new RedisProbe(
      new Redis(url, {
        connectionName: `lanx:health:${name}`,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 0,
        connectTimeout: PROBE_TIMEOUT_MS,
        commandTimeout: PROBE_TIMEOUT_MS,
      }),
    );
  }

  async ping(): Promise<void> {
    await this.client.ping();
  }

  onApplicationShutdown(): void {
    this.client.disconnect();
  }
}

import type { OnApplicationShutdown } from "@nestjs/common";
import { Redis } from "ioredis";

export const PROBE_TIMEOUT_MS = 1_000;

// Never queues commands while disconnected, so a ping to an unreachable Redis fails at once.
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

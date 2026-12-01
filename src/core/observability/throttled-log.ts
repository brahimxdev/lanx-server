import type { Logger } from "@nestjs/common";

export const throttledWarn = (logger: Logger, intervalMs: number) => {
  let lastLoggedAt = Number.NEGATIVE_INFINITY;
  let suppressed = 0;

  return (message: string, err?: unknown): void => {
    const now = Date.now();
    if (now - lastLoggedAt < intervalMs) {
      suppressed++;
      return;
    }

    const reason = err === undefined ? "" : `: ${err instanceof Error ? err.message : String(err)}`;
    const extra = suppressed > 0 ? ` (${suppressed} similar suppressed)` : "";
    logger.warn(`${message}${reason}${extra}`);

    lastLoggedAt = now;
    suppressed = 0;
  };
};

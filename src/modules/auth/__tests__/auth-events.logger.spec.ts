import { type AuthenticationEvent, AuthenticationEvents } from "@nestjs/authentication";
import { Logger } from "@nestjs/common";
import { Subject } from "rxjs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthEventsLogger } from "../auth-events.logger.js";

const setup = () => {
  const subject = new Subject<AuthenticationEvent>();
  const events = { events$: subject.asObservable() } as unknown as AuthenticationEvents;
  const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
  const logger = new AuthEventsLogger(events);
  logger.onModuleInit();
  return { subject, warn, logger };
};

describe("AuthEventsLogger", () => {
  afterEach(() => vi.restoreAllMocks());

  it("logs refresh-token-reused at warn with the user and family ids", () => {
    const { subject, warn } = setup();

    subject.next({ type: "refresh-token-reused", userId: "user-1", tokenFamilyId: "family-1" });

    expect(warn).toHaveBeenCalledOnce();
    const [message] = warn.mock.calls[0] ?? [];
    expect(message).toContain("user-1");
    expect(message).toContain("family-1");
  });

  it("ignores other events", () => {
    const { subject, warn } = setup();

    subject.next({ type: "sign-out", userId: "user-1", tokenFamilyId: "family-1" });

    expect(warn).not.toHaveBeenCalled();
  });

  it("stops listening on module destroy", () => {
    const { subject, warn, logger } = setup();

    logger.onModuleDestroy();
    subject.next({ type: "refresh-token-reused", userId: "user-1", tokenFamilyId: "family-1" });

    expect(warn).not.toHaveBeenCalled();
  });
});

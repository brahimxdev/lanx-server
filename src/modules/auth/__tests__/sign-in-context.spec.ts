import { describe, expect, it } from "vitest";
import { resolveDevice, signInContextOf } from "../sessions/sign-in-context.js";

const VALID = "abcdefghijklmnopqrstuv";

describe("resolveDevice", () => {
  it("prefers the X-Device-Id header over the cookie", () => {
    const device = resolveDevice(VALID, "cookie-device-id-0000000000");
    expect(device).toMatchObject({ id: VALID, isNew: false });
  });

  it("falls back to the cookie", () => {
    expect(resolveDevice(undefined, VALID)).toMatchObject({ id: VALID, isNew: false });
  });

  it.each([["short"], ["has spaces in it, which is not allowed"], ["x".repeat(65)], [42]])(
    "ignores the malformed id %s and mints a new one",
    (value) => {
      const device = resolveDevice(value, undefined);
      expect(device.isNew).toBe(true);
      expect(device.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    },
  );

  it("hashes the same id the same way, and never stores it raw", () => {
    const a = resolveDevice(VALID, undefined);
    const b = resolveDevice(undefined, VALID);
    expect(a.idHash).toBe(b.idHash);
    expect(a.idHash).not.toContain(VALID);
  });
});

describe("signInContextOf", () => {
  it("reads the agent, the cookie and the client ip", () => {
    const context = signInContextOf({
      ip: "::ffff:203.0.113.7",
      headers: { "user-agent": "curl/8.7.1", cookie: `theme=dark; lanx_did=${VALID}` },
    });
    expect(context).toMatchObject({
      device: { id: VALID, isNew: false },
      userAgent: "curl/8.7.1",
      ip: "203.0.113.7",
    });
  });

  it("caps a long user agent", () => {
    const context = signInContextOf({ headers: { "user-agent": "x".repeat(2000) } });
    expect(context.userAgent).toHaveLength(512);
    expect(context.ip).toBeNull();
  });
});

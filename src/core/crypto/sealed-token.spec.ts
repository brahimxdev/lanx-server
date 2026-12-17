import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { revealToken, sealToken } from "./sealed-token.js";

const key = randomBytes(32);
const otherKey = randomBytes(32);

describe("sealed token", () => {
  it("reveals what it sealed", () => {
    expect(revealToken(sealToken("secret-token", key), [key])).toBe("secret-token");
  });

  it("tries each key in turn", () => {
    expect(revealToken(sealToken("secret-token", key), [otherKey, key])).toBe("secret-token");
  });

  it("reveals nothing with the wrong key", () => {
    expect(revealToken(sealToken("secret-token", key), [otherKey])).toBeNull();
  });

  it("reveals nothing from a tampered or truncated value", () => {
    const sealed = Buffer.from(sealToken("secret-token", key), "base64url");
    sealed[sealed.length - 1]! ^= 1;
    expect(revealToken(sealed.toString("base64url"), [key])).toBeNull();
    expect(revealToken("short", [key])).toBeNull();
  });
});

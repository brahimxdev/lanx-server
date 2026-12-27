import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { PublicLinksConfig } from "@/config/public-links.config.js";
import { isWellFormedToken } from "./is-well-formed-token.js";
import { PublicLinksService } from "./public-links.service.js";

const FRONTEND = "https://app.lanx.example";
const keyA = randomBytes(32);
const keyB = randomBytes(32);

const serviceWith = (current: Buffer, previous?: Buffer) =>
  new PublicLinksService({
    encryptionKey: current,
    ...(previous && { previousEncryptionKey: previous }),
    frontendBaseUrl: FRONTEND,
  } as PublicLinksConfig);

const tamper = (ciphertext: string, index: number): string => {
  const bytes = Buffer.from(ciphertext, "base64url");
  bytes[index] = (bytes[index] ?? 0) ^ 0x01;
  return bytes.toString("base64url");
};

describe("PublicLinksService", () => {
  const service = serviceWith(keyA);

  it("issues a 43-char base64url token from 32 random bytes", () => {
    const { token } = service.issue();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(token, "base64url")).toHaveLength(32);
    expect(isWellFormedToken(token)).toBe(true);
  });

  it("issues a different token each time", () => {
    expect(service.issue().token).not.toBe(service.issue().token);
  });

  it("hashes with SHA-256 hex, stably, and the issued hash matches", () => {
    const { token, hash } = service.issue();
    expect(service.hashToken(token)).toBe(hash);
    expect(hash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("reveals its own ciphertext", () => {
    const { token, ciphertext } = service.issue();
    expect(service.reveal(ciphertext)).toBe(token);
  });

  it("seals as base64url(iv ‖ tag ‖ ciphertext)", () => {
    const { ciphertext } = service.issue();
    expect(ciphertext).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(Buffer.from(ciphertext, "base64url")).toHaveLength(12 + 16 + 43);
  });

  it("uses a fresh IV for every seal", () => {
    const ivOf = (ciphertext: string) =>
      Buffer.from(ciphertext, "base64url").subarray(0, 12).toString("hex");
    expect(ivOf(service.issue().ciphertext)).not.toBe(ivOf(service.issue().ciphertext));
  });

  describe("key rotation", () => {
    it("reveals old ciphertexts with the previous key and seals new ones with the current", () => {
      const old = serviceWith(keyA).issue();
      const rotated = serviceWith(keyB, keyA);

      expect(rotated.reveal(old.ciphertext)).toBe(old.token);

      const fresh = rotated.issue();
      expect(rotated.reveal(fresh.ciphertext)).toBe(fresh.token);
      expect(serviceWith(keyB).reveal(fresh.ciphertext)).toBe(fresh.token);
      expect(serviceWith(keyA).reveal(fresh.ciphertext)).toBeNull();
    });
  });

  describe("reveal failures", () => {
    const { ciphertext } = service.issue();

    it.each([
      ["the IV", 0],
      ["the tag", 12],
      ["the ciphertext", 30],
    ])("returns null when %s is tampered with", (_, index) => {
      expect(service.reveal(tamper(ciphertext, index))).toBeNull();
    });

    it("returns null for an unknown key", () => {
      expect(serviceWith(keyB).reveal(ciphertext)).toBeNull();
      expect(serviceWith(randomBytes(32), keyB).reveal(ciphertext)).toBeNull();
    });

    it.each([
      ["empty", ""],
      ["too short", Buffer.alloc(28).toString("base64url")],
      ["not base64url", "!!!not-a-ciphertext!!!"],
      ["random bytes", randomBytes(80).toString("base64url")],
    ])("returns null for %s input", (_, input) => {
      expect(service.reveal(input)).toBeNull();
    });
  });

  it("builds the frontend URL for a kind", () => {
    const { token } = service.issue();
    expect(service.urlFor("proposals", token)).toBe(`${FRONTEND}/p/proposals/${token}`);
  });

  it("builds the frontend URL for a contract", () => {
    const { token } = service.issue();
    expect(service.urlFor("contracts", token)).toBe(`${FRONTEND}/p/contracts/${token}`);
  });

  it("builds the frontend URL for an invoice", () => {
    const { token } = service.issue();
    expect(service.urlFor("invoices", token)).toBe(`${FRONTEND}/p/invoices/${token}`);
  });
});

describe("isWellFormedToken", () => {
  const valid = "A".repeat(42) + "_";

  it("accepts 43 base64url characters", () => {
    expect(isWellFormedToken(valid)).toBe(true);
    expect(isWellFormedToken("-".repeat(43))).toBe(true);
  });

  it.each([
    ["42 chars", "A".repeat(42)],
    ["44 chars", "A".repeat(44)],
    ["a +", "A".repeat(42) + "+"],
    ["a /", "A".repeat(42) + "/"],
    ["padding", "A".repeat(42) + "="],
    ["a newline", valid + "\n"],
    ["empty", ""],
  ])("rejects %s", (_, token) => {
    expect(isWellFormedToken(token)).toBe(false);
  });
});

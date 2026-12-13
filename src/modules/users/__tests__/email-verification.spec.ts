import { describe, expect, it } from "vitest";
import {
  canRequestVerification,
  initialEmailVerifiedAt,
  isEmailVerified,
  isVerificationNoOp,
} from "../domain/email-verification.js";

const NOW = new Date("2026-12-12T10:00:00Z");
const unverified = { emailVerifiedAt: null };
const verified = { emailVerifiedAt: NOW };

describe("email verification (TRD §5.1)", () => {
  describe("isEmailVerified", () => {
    it("is false while email_verified_at is null", () => {
      expect(isEmailVerified(unverified)).toBe(false);
    });

    it("is true once email_verified_at is set", () => {
      expect(isEmailVerified(verified)).toBe(true);
    });
  });

  describe("verify (link or password reset)", () => {
    it("unverified → verified: the verification is applied", () => {
      expect(isVerificationNoOp(unverified)).toBe(false);
    });

    it("verified → verified: verifying again is a no-op", () => {
      expect(isVerificationNoOp(verified)).toBe(true);
    });
  });

  describe("request a new link", () => {
    it("is allowed while unverified", () => {
      expect(canRequestVerification(unverified)).toBe(true);
    });

    it("is refused once verified (409 AUTH_EMAIL_ALREADY_VERIFIED)", () => {
      expect(canRequestVerification(verified)).toBe(false);
    });
  });

  describe("create from a provider", () => {
    it("is verified at creation when the provider verified the email", () => {
      expect(initialEmailVerifiedAt(true, NOW)).toBe(NOW);
    });

    it("stays unverified when the provider didn't verify the email", () => {
      expect(initialEmailVerifiedAt(false, NOW)).toBeNull();
    });
  });
});

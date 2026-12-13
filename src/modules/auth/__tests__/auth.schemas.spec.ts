import { describe, expect, it } from "vitest";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/config/index.js";
import { signInRequestSchema, signUpRequestSchema } from "../auth.schemas.js";

const validSignUp = {
  email: "ada@example.com",
  password: "correct horse battery",
  name: "Ada Lovelace",
};

describe("signUpRequestSchema", () => {
  it("trims and lowercases the email", () => {
    const parsed = signUpRequestSchema.parse({ ...validSignUp, email: "  Ada@Example.COM " });
    expect(parsed.email).toBe("ada@example.com");
  });

  it("refuses an invalid email, and one over 254 characters", () => {
    expect(signUpRequestSchema.safeParse({ ...validSignUp, email: "ada" }).success).toBe(false);
    const long = `${"a".repeat(64)}@${"b".repeat(186)}.com`;
    expect(long.length).toBe(255);
    expect(signUpRequestSchema.safeParse({ ...validSignUp, email: long }).success).toBe(false);
  });

  it(`accepts passwords of ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters`, () => {
    for (const length of [PASSWORD_MIN_LENGTH, PASSWORD_MAX_LENGTH]) {
      const result = signUpRequestSchema.safeParse({
        ...validSignUp,
        password: "p".repeat(length),
      });
      expect(result.success).toBe(true);
    }
  });

  it("refuses passwords just outside the bounds", () => {
    for (const length of [PASSWORD_MIN_LENGTH - 1, PASSWORD_MAX_LENGTH + 1]) {
      const result = signUpRequestSchema.safeParse({
        ...validSignUp,
        password: "p".repeat(length),
      });
      expect(result.success).toBe(false);
    }
  });

  it("trims the name and refuses an empty one", () => {
    expect(signUpRequestSchema.parse({ ...validSignUp, name: "  Ada " }).name).toBe("Ada");
    expect(signUpRequestSchema.safeParse({ ...validSignUp, name: "   " }).success).toBe(false);
  });

  it("accepts a known timezone and refuses an unknown one", () => {
    expect(
      signUpRequestSchema.safeParse({ ...validSignUp, timezone: "Africa/Lagos" }).success,
    ).toBe(true);
    expect(signUpRequestSchema.safeParse({ ...validSignUp, timezone: "Mars/Base" }).success).toBe(
      false,
    );
  });

  it("refuses unknown fields", () => {
    expect(signUpRequestSchema.safeParse({ ...validSignUp, role: "admin" }).success).toBe(false);
  });
});

describe("signInRequestSchema", () => {
  it("doesn't enforce the policy minimum: old passwords keep working", () => {
    expect(
      signInRequestSchema.safeParse({ email: "ada@example.com", password: "short" }).success,
    ).toBe(true);
  });

  it("refuses an empty password and one over the cap", () => {
    for (const password of ["", "p".repeat(PASSWORD_MAX_LENGTH + 1)]) {
      expect(signInRequestSchema.safeParse({ email: "ada@example.com", password }).success).toBe(
        false,
      );
    }
  });

  it("normalises the email as sign-up does", () => {
    const parsed = signInRequestSchema.parse({ email: " ADA@example.com", password: "x" });
    expect(parsed.email).toBe("ada@example.com");
  });
});

import { describe, expect, it } from "vitest";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/config/index.js";
import {
  changePasswordRequestSchema,
  passwordResetConfirmSchema,
  passwordResetRequestSchema,
  signInRequestSchema,
  signUpRequestSchema,
} from "../auth.schemas.js";

const validSignUp = {
  email: "ada@example.com",
  password: "correct horse battery",
  firstName: "Ada",
  lastName: "Lovelace",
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

  it("counts an emoji password in characters, not UTF-16 units", () => {
    const tenEmoji = "🔑".repeat(PASSWORD_MIN_LENGTH);
    const sixtyFourEmoji = "🔑".repeat(64);
    expect(signUpRequestSchema.safeParse({ ...validSignUp, password: tenEmoji }).success).toBe(
      true,
    );
    expect(
      signUpRequestSchema.safeParse({ ...validSignUp, password: "🔑".repeat(9) }).success,
    ).toBe(false);
    expect(
      signUpRequestSchema.safeParse({ ...validSignUp, password: sixtyFourEmoji.repeat(2) }).success,
    ).toBe(true);
  });

  it("trims the first name and refuses an empty or missing one", () => {
    expect(signUpRequestSchema.parse({ ...validSignUp, firstName: "  Ada " }).firstName).toBe(
      "Ada",
    );
    expect(signUpRequestSchema.safeParse({ ...validSignUp, firstName: "   " }).success).toBe(false);
    const { firstName: _first, ...noFirstName } = validSignUp;
    expect(signUpRequestSchema.safeParse(noFirstName).success).toBe(false);
  });

  it("makes the last name optional, and trims it", () => {
    const { lastName: _last, ...noLastName } = validSignUp;
    expect(signUpRequestSchema.safeParse(noLastName).success).toBe(true);
    expect(signUpRequestSchema.parse({ ...validSignUp, lastName: " Lovelace " }).lastName).toBe(
      "Lovelace",
    );
    expect(
      signUpRequestSchema.safeParse({ ...validSignUp, lastName: "x".repeat(101) }).success,
    ).toBe(false);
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

describe("passwordResetRequestSchema", () => {
  it("normalises the email and refuses unknown fields", () => {
    expect(passwordResetRequestSchema.parse({ email: " ADA@example.com" })).toEqual({
      email: "ada@example.com",
    });
    expect(
      passwordResetRequestSchema.safeParse({ email: "ada@example.com", extra: 1 }).success,
    ).toBe(false);
  });
});

describe("passwordResetConfirmSchema", () => {
  const valid = { token: "t".repeat(43), password: "correct horse battery" };

  it("accepts a token and a new password that meets the policy", () => {
    expect(passwordResetConfirmSchema.safeParse(valid).success).toBe(true);
  });

  it("refuses a short password, an empty or overlong token, and unknown fields", () => {
    for (const body of [
      { ...valid, password: "p".repeat(PASSWORD_MIN_LENGTH - 1) },
      { ...valid, token: "" },
      { ...valid, token: "t".repeat(201) },
      { ...valid, extra: 1 },
    ]) {
      expect(passwordResetConfirmSchema.safeParse(body).success).toBe(false);
    }
  });
});

describe("changePasswordRequestSchema", () => {
  it("checks the current password like sign-in and the new one against the policy", () => {
    expect(
      changePasswordRequestSchema.safeParse({
        currentPassword: "short",
        newPassword: "correct horse battery",
      }).success,
    ).toBe(true);
    expect(
      changePasswordRequestSchema.safeParse({ currentPassword: "short", newPassword: "short" })
        .success,
    ).toBe(false);
    expect(
      changePasswordRequestSchema.safeParse({
        currentPassword: "",
        newPassword: "correct horse battery",
      }).success,
    ).toBe(false);
  });
});

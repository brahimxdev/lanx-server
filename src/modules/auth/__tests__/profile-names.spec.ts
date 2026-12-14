import { describe, expect, it } from "vitest";
import { profileNames } from "../domain/profile-names.js";

const EMAIL = "grace@example.test";

describe("profileNames", () => {
  it("takes given_name and family_name when the provider sends them", () => {
    expect(
      profileNames(
        { name: "Ada King", claims: { given_name: " Ada ", family_name: "Lovelace" } },
        EMAIL,
      ),
    ).toEqual({ firstName: "Ada", lastName: "Lovelace" });
  });

  it("keeps given_name without a family_name", () => {
    expect(profileNames({ claims: { given_name: "Ada", family_name: "  " } }, EMAIL)).toEqual({
      firstName: "Ada",
      lastName: null,
    });
  });

  it("splits the display name at its first space", () => {
    expect(profileNames({ name: "  Ada   King Lovelace ", claims: {} }, EMAIL)).toEqual({
      firstName: "Ada",
      lastName: "King Lovelace",
    });
  });

  it("uses a one-word display name as the first name", () => {
    expect(profileNames({ name: "octocat", claims: {} }, EMAIL)).toEqual({
      firstName: "octocat",
      lastName: null,
    });
  });

  it("falls back to the email's local part, ignoring non-string claims", () => {
    expect(profileNames({ name: " ", claims: { given_name: 42 } }, EMAIL)).toEqual({
      firstName: "grace",
      lastName: null,
    });
  });

  it("clips each name to 100 code points", () => {
    const long = "é".repeat(150);
    const { firstName, lastName } = profileNames(
      { claims: { given_name: long, family_name: long } },
      EMAIL,
    );
    expect(Array.from(firstName)).toHaveLength(100);
    expect(Array.from(lastName ?? "")).toHaveLength(100);
  });
});

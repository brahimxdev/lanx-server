import { describe, expect, it } from "vitest";
import {
  isProfessionCode,
  PROFESSION_CATEGORIES,
  PROFESSION_CODES,
  PROFESSIONS,
  professionLabel,
} from "../professions.js";

describe("professions", () => {
  it("uses snake_case codes the database check accepts", () => {
    for (const code of PROFESSION_CODES) {
      expect(code).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(code.length).toBeLessThanOrEqual(50);
    }
  });

  it("has a distinct label for every code", () => {
    const labels = PROFESSION_CODES.map((code) => PROFESSIONS[code].label.toLowerCase());
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("uses every category", () => {
    const used = new Set(PROFESSION_CODES.map((code) => PROFESSIONS[code].category));
    expect([...used].sort()).toEqual([...PROFESSION_CATEGORIES].sort());
  });

  it("has other, alone in its category", () => {
    expect(PROFESSIONS.other).toEqual({ label: "Other", category: "other" });
    const inOther = PROFESSION_CODES.filter((code) => PROFESSIONS[code].category === "other");
    expect(inOther).toEqual(["other"]);
  });

  it.each(["web_developer", "other"])("accepts %s", (code) => {
    expect(isProfessionCode(code)).toBe(true);
  });

  it.each(["Web developer", "web-developer", "wizard", ""])("refuses %j", (code) => {
    expect(isProfessionCode(code)).toBe(false);
  });
});

describe("professionLabel", () => {
  it.each([
    [null, null, null],
    ["web_developer", null, "Web developer"],
    ["web_developer", "ignored", "Web developer"],
    ["other", "Tattoo artist", "Tattoo artist"],
    ["other", null, "Other"],
    ["other", "", "Other"],
    ["not_a_code", null, null],
  ])("labels %j with %j as %j", (code, other, label) => {
    expect(professionLabel(code, other)).toBe(label);
  });
});

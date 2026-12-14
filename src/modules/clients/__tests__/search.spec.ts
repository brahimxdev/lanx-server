import { describe, expect, it } from "vitest";
import { toLikePattern } from "../domain/search.js";

describe("toLikePattern", () => {
  it.each([
    ["50%", String.raw`%50\%%`],
    ["a_b", String.raw`%a\_b%`],
    [String.raw`back\slash`, String.raw`%back\\slash%`],
    [String.raw`\%_`, String.raw`%\\\%\_%`],
    ["Acme Ltd", "%Acme Ltd%"],
    ["Ọ̀yọ́ Café 東京", "%Ọ̀yọ́ Café 東京%"],
  ])("%s → %s", (q, pattern) => {
    expect(toLikePattern(q)).toBe(pattern);
  });
});

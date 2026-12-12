import { describe, expect, it } from "vitest";
import { FILE_STATUSES } from "../domain/file-status.js";
import { publicUrlOf } from "../domain/public-url.js";

const BASE_URL = "https://assets.example.test/";
const KEY = "avatar/0193c0de-0000-7000-8000-000000000001.webp";

describe("publicUrlOf", () => {
  it("joins the base URL and the key of a ready public file", () => {
    expect(publicUrlOf({ visibility: "public", status: "ready", storageKey: KEY }, BASE_URL)).toBe(
      `https://assets.example.test/${KEY}`,
    );
  });

  it("is null for a private file, even when ready", () => {
    expect(
      publicUrlOf(
        { visibility: "private", status: "ready", storageKey: "owners/o/receipt/f" },
        BASE_URL,
      ),
    ).toBeNull();
  });

  it.each(FILE_STATUSES.filter((status) => status !== "ready"))(
    "is null for a %s public file",
    (status) => {
      expect(publicUrlOf({ visibility: "public", status, storageKey: KEY }, BASE_URL)).toBeNull();
    },
  );
});

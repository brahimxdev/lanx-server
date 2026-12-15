import type { PrivatePurpose, PublicPurpose } from "./file-purposes.js";
import { privateKey, publicKey, publicUrl, stagingKey } from "./storage-keys.js";

const OWNER = "0193a2b4-5c6d-7e8f-9a0b-1c2d3e4f5a6b";
const FILE = "0193a2b4-5c6d-7e8f-9a0b-6b5a4f3e2d1c";

const BAD_IDS = ["", "not-a-uuid", "../x", `${OWNER}/../other`, `${OWNER} `, "staging/x"];

describe("storage keys", () => {
  it("builds the staging key", () => {
    expect(stagingKey(OWNER, FILE)).toBe(`staging/${OWNER}/${FILE}`);
  });

  it("builds the private key with the owner and purpose", () => {
    expect(privateKey(OWNER, "receipt", FILE)).toBe(`owners/${OWNER}/receipt/${FILE}`);
    expect(privateKey(OWNER, "invoice_pdf", FILE)).toBe(`owners/${OWNER}/invoice_pdf/${FILE}`);
  });

  it("builds the public key without the owner", () => {
    expect(publicKey("avatar", FILE)).toBe(`avatar/${FILE}.webp`);
    expect(publicKey("logo", FILE)).toBe(`logo/${FILE}.webp`);
  });

  it("types each builder to its bucket's purposes", () => {
    expectTypeOf(publicKey).parameter(0).toEqualTypeOf<PublicPurpose>();
    expectTypeOf(privateKey).parameter(1).toEqualTypeOf<PrivatePurpose>();
  });

  it.each(BAD_IDS)("rejects %j as an owner or file ID", (bad) => {
    expect(() => stagingKey(bad, FILE)).toThrow(/ownerId/);
    expect(() => stagingKey(OWNER, bad)).toThrow(/fileId/);
    expect(() => privateKey(bad, "receipt", FILE)).toThrow(/ownerId/);
    expect(() => privateKey(OWNER, "receipt", bad)).toThrow(/fileId/);
    expect(() => publicKey("avatar", bad)).toThrow(/fileId/);
  });

  it("throws a plain Error, not an AppException", () => {
    expect(() => stagingKey("x", FILE)).toThrow(Error);
  });
});

describe("publicUrl", () => {
  const key = `avatar/${FILE}.webp`;
  const expected = `https://assets.example.com/${key}`;

  it.each([
    ["https://assets.example.com", key],
    ["https://assets.example.com/", key],
    ["https://assets.example.com//", key],
    ["https://assets.example.com/", `/${key}`],
  ])("joins %j and %j with exactly one slash", (base, k) => {
    expect(publicUrl(base, k)).toBe(expected);
  });

  it("keeps a base path", () => {
    expect(publicUrl("https://cdn.example.com/lanx/", key)).toBe(
      `https://cdn.example.com/lanx/${key}`,
    );
  });
});

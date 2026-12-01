import { globSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { PlatformErrors } from "../src/core/errors/index.js";

const root = join(import.meta.dirname, "..");
const moduleErrorFiles = globSync("src/modules/*/*.errors.ts", { cwd: root });

/** Every error definition exported by every module, with where it came from. */
const loadCatalog = async () => {
  const entries: { source: string; key: string; value: unknown }[] = Object.entries(
    PlatformErrors,
  ).map(([key, value]) => ({ source: "PlatformErrors", key, value }));

  for (const file of moduleErrorFiles) {
    const exports: Record<string, unknown> = await import(pathToFileURL(join(root, file)).href);
    for (const [name, map] of Object.entries(exports)) {
      for (const [key, value] of Object.entries(map as Record<string, unknown>)) {
        entries.push({ source: `${relative(root, file)}#${name}`, key, value });
      }
    }
  }
  return entries;
};

describe("error catalog", () => {
  it("finds module error files", () => {
    expect(moduleErrorFiles.length).toBeGreaterThan(0);
  });

  it("only holds well-formed definitions whose code matches their key", async () => {
    for (const { source, key, value } of await loadCatalog()) {
      expect(value, `${source}.${key}`).toMatchObject({
        code: key,
        status: expect.any(Number),
        title: expect.any(String),
        detail: expect.any(String),
      });
    }
  });

  it("never defines the same code twice", async () => {
    const seen = new Map<string, string>();
    for (const { source, key } of await loadCatalog()) {
      expect(seen.get(key), `${key} is defined in ${seen.get(key)} and ${source}`).toBeUndefined();
      seen.set(key, source);
    }
  });
});

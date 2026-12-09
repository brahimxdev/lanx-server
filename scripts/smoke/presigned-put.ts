/**
 * Smoke test: does the store enforce the Content-Length and Content-Type
 * signed into a presigned PUT? Run against a real bucket:
 *
 *   npm run smoke:storage
 *
 * Writes one object under smoke/ in the private bucket, then deletes it.
 * Exits non-zero on any unexpected status. Never prints the signed URL.
 */
import { randomUUID } from "node:crypto";
import { storageConfig } from "@/config/index.js";
import { createDisk } from "@/core/storage/index.js";

const SIZE = 100;
const CONTENT_TYPE = "text/plain";

interface Attempt {
  name: string;
  body: Buffer;
  contentType: string;
  expected: number;
}

const attempts: Attempt[] = [
  { name: "exact length and type", body: Buffer.alloc(SIZE, "a"), contentType: CONTENT_TYPE, expected: 200 },
  { name: "one byte longer", body: Buffer.alloc(SIZE + 1, "a"), contentType: CONTENT_TYPE, expected: 403 },
  { name: "wrong Content-Type", body: Buffer.alloc(SIZE, "a"), contentType: "image/png", expected: 403 },
];

const main = async (): Promise<void> => {
  const config = storageConfig();
  const disk = createDisk(config, config.buckets.private);
  const key = `smoke/${randomUUID()}`;

  const upload = await disk.signedUpload(key, {
    contentType: CONTENT_TYPE,
    contentLength: SIZE,
    expiresIn: "5m",
  });

  const results: { attempt: string; expected: number; actual: number | string; ok: boolean }[] = [];

  try {
    for (const { name, body, contentType, expected } of attempts) {
      // Headers is case-insensitive, so set() replaces the signed values instead of duplicating them.
      const headers = new Headers(upload.headers);
      headers.set("Content-Type", contentType);
      headers.set("Content-Length", String(body.length));

      const response = await fetch(upload.url, { method: upload.method, headers, body }).catch((error: unknown) => error as Error);

      const actual = response instanceof Error ? `error: ${response.message}` : response.status;
      results.push({ attempt: name, expected, actual, ok: actual === expected });
    }
  } finally {
    await disk.delete(key).catch((error: unknown) => {
      console.warn(`Could not delete ${key}:`, (error as Error).message);
    });
  }

  console.log(`\nPresigned PUT smoke test, bucket "${config.buckets.private.name}"\n`);
  console.table(results);

  if (results.some(({ ok }) => !ok)) {
    console.error("\n❌ Unexpected status. Record it in docs/runbooks/storage.md.\n");
    process.exitCode = 1;
  } else {
    console.log("\n✅ The store enforces the signed Content-Length and Content-Type.\n");
  }
};

await main();

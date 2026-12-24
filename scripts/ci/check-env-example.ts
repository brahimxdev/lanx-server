import { globSync, readFileSync } from "node:fs";

const read = (path: string): string => readFileSync(path, "utf8");
const matches = (text: string, pattern: RegExp): string[] =>
  [...text.matchAll(pattern)].map((match) => match[1] ?? "");

const used = new Map<string, string>();
for (const path of globSync("src/**/*.ts").filter((file) => !file.endsWith(".spec.ts"))) {
  const text = read(path);
  const names = matches(text, /process\.env\.([A-Z][A-Z0-9_]*)/g);
  if (path.endsWith(".config.ts")) names.push(...matches(text, /^\s+([A-Z][A-Z0-9_]*):/gm));
  for (const name of names) if (!used.has(name)) used.set(name, path);
}
if (used.size === 0)
  throw new Error("Found no environment variables in src/; is the cwd the root?");

const documented = new Set(matches(read(".env.example"), /^#?\s*([A-Z][A-Z0-9_]*)=/gm));
const missing = [...used].filter(([name]) => !documented.has(name));

if (missing.length > 0) {
  console.error("Missing from .env.example:");
  for (const [name, path] of missing) console.error(`  ${name} (${path})`);
  process.exit(1);
}
console.log(`.env.example documents all ${used.size} variables.`);

import { existsSync, globSync, readFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { parse } from "yaml";

interface Variable {
  name: string;
  value?: unknown;
}
interface BrunoFile {
  info?: { seq?: number };
  runtime?: { variables?: Variable[] };
  variables?: Variable[];
}

const ROOT = "lanx-api";
const LOCAL = `${ROOT}/environments/local.yml`;
const PRODUCTION = `${ROOT}/environments/production.yml`;
const LOCAL_ONLY = new Set(["devEmail", "devPassword"]);
const SECRET = /password|token|secret|key/i;

const problems: string[] = [];
const texts = new Map<string, string>();
const files = new Map<string, BrunoFile>();

for (const path of globSync(`${ROOT}/**/*.yml`).sort()) {
  const text = readFileSync(path, "utf8");
  texts.set(path, text);
  try {
    files.set(path, (parse(text) ?? {}) as BrunoFile);
  } catch (error) {
    problems.push(`${path}: ${error instanceof Error ? error.message : "does not parse"}`);
  }
}
for (const path of [LOCAL, PRODUCTION]) {
  if (!existsSync(path)) throw new Error(`${path} not found; is the cwd the root?`);
}
for (const path of globSync(`${ROOT}/**/*.bru`)) {
  problems.push(`${path}: the collection is OpenCollection YAML, not .bru`);
}

const seqs = new Map<string, string>();
for (const [path, file] of files) {
  const seq = file.info?.seq;
  if (seq === undefined) continue;
  const folder = basename(path) === "folder.yml" ? dirname(dirname(path)) : dirname(path);
  const slot = `${folder}#${seq}`;
  const other = seqs.get(slot);
  if (other) problems.push(`${path}: seq ${seq} is already used by ${other}`);
  else seqs.set(slot, path);
}

const names = (variables: Variable[] = []): string[] => variables.map(({ name }) => name);
const local = new Set(names(files.get(LOCAL)?.variables));
const productionVariables = files.get(PRODUCTION)?.variables ?? [];
const production = new Set(names(productionVariables));

for (const name of local) {
  if (!production.has(name) && !LOCAL_ONLY.has(name)) {
    problems.push(`${PRODUCTION}: ${name} is in local.yml but not here`);
  }
}
for (const name of production) {
  if (!local.has(name)) problems.push(`${LOCAL}: ${name} is in production.yml but not here`);
}
for (const { name, value } of productionVariables) {
  if (SECRET.test(name) && value !== "" && value != null) {
    problems.push(`${PRODUCTION}: ${name} must be blank; the collection is committed`);
  }
}

const setByScripts = new Set(
  [...texts.values()].flatMap((text) =>
    [...text.matchAll(/bru\.setEnvVar\(\s*["'](\w+)["']/g)].map((match) => match[1]),
  ),
);
for (const [path, file] of files) {
  const own = new Set(names(file.runtime?.variables));
  const used = [...(texts.get(path) ?? "").matchAll(/\{\{\s*([^${}\s]+)\s*\}\}/g)];
  for (const name of new Set(used.map((match) => match[1] ?? ""))) {
    if (!local.has(name) && !setByScripts.has(name) && !own.has(name)) {
      problems.push(`${path}: {{${name}}} is not defined anywhere`);
    }
  }
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`${files.size} Bruno files are consistent.`);

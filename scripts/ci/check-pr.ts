import { execFileSync } from "node:child_process";

const TYPES = "feat|fix|refactor|test|docs|chore|perf";
const SUBJECT = new RegExp(`^(${TYPES})\\([a-z0-9-]+\\)!?: [a-z0-9].*[^.\\s]$`);
const BRANCH = new RegExp(`^(${TYPES})/[a-z0-9-]+/[a-z0-9-]+$`);
const MAX_SUBJECT = 72;

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

const subjectProblem = (subject: string): string | undefined => {
  if (!SUBJECT.test(subject)) {
    return "expected <type>(<scope>): <subject>, lowercase, with no final period";
  }
  if (subject.length > MAX_SUBJECT) return `${subject.length} characters, at most ${MAX_SUBJECT}`;
  return undefined;
};

const problems: string[] = [];

const branch = required("PR_BRANCH");
if (!BRANCH.test(branch)) problems.push(`Branch "${branch}": expected <type>/<scope>/<task>`);

const title = required("PR_TITLE");
const titleProblem = subjectProblem(title);
if (titleProblem) problems.push(`PR title "${title}": ${titleProblem}`);

const range = `${required("BASE_SHA")}..${required("HEAD_SHA")}`;
const log = execFileSync("git", ["log", "--no-merges", "--format=%h %s", range], {
  encoding: "utf8",
}).trim();
const commits = log === "" ? [] : log.split("\n");
for (const line of commits) {
  const [sha = ""] = line.split(" ", 1);
  const problem = subjectProblem(line.slice(sha.length + 1));
  if (problem) problems.push(`Commit ${line}: ${problem}`);
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  console.error(`\nTypes: ${TYPES.replaceAll("|", ", ")}`);
  process.exit(1);
}
console.log(`Branch, title and ${commits.length} commit(s) follow the conventions.`);

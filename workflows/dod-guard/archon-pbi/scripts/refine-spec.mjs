import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeManifest } from "../../archon-shared/mcp/scoped-files.mjs";
import { runCli } from "../../archon-shared/scripts/cli.mjs";

const SPEC_FILE = "refined-spec.md";
const INPUT_FILE = "refinement-input.json";
const OTHER_ISSUES_FILE = "refinement-others.json";
const REQUIRED_HEADINGS = ["## Request", "## Goal", "## Acceptance criteria", "## Out of scope"];

function selection(repository, issue) {
  if (!/^[\w.-]+\/[\w.-]+$/u.test(repository ?? "")) throw new Error("Expected repository owner/name");
  if (!/^[1-9]\d*$/u.test(String(issue ?? ""))) throw new Error("Expected a selected issue number");
  return String(issue);
}

function gh(args, cwd) {
  return execFileSync("gh", args, { cwd, encoding: "utf8", windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
}

export function prepare({ repository, issue, dir, repo, dodGuard }, runGh = gh) {
  const selectedIssue = selection(repository, issue);
  const artifacts = realpathSync(dir);
  const checkout = realpathSync(repo);
  const guidance = realpathSync(dodGuard);
  const source = join(artifacts, INPUT_FILE);
  const otherIssues = join(artifacts, OTHER_ISSUES_FILE);
  const result = runGh([
    "issue", "view", selectedIssue, "--repo", repository, "--json", "body,comments,labels",
  ], checkout);
  const input = JSON.parse(result);
  writeFileSync(source, `${JSON.stringify(input, null, 2)}\n`, "utf8");
  const tracked = execFileSync("git", ["ls-files", "-z", "--cached"], {
    cwd: checkout, encoding: "utf8", windowsHide: true, maxBuffer: 4 * 1024 * 1024,
  }).split("\0").filter(Boolean);
  writeManifest(artifacts, "refine-files.json", {
    read: { checkout: { root: checkout, tracked }, dod_guard: guidance, other_issues: otherIssues, source },
    write: { spec: join(artifacts, SPEC_FILE) },
  });
  return join(artifacts, INPUT_FILE);
}

export function prepareCommand(args, runGh = gh) {
  return prepare({ ...args, dodGuard: args["dod-guard"] }, runGh);
}

function validateHeadings(text) {
  const missing = REQUIRED_HEADINGS.find(
    (heading) => !new RegExp(`^${heading.replaceAll(" ", "[ ]")}$`, "mu").test(text),
  );
  if (missing) throw new Error(`refined body needs ${missing}`);
}

function validateAcceptance(text) {
  const acceptance = text.split(/^## /mu).find((section) => section.startsWith("Acceptance criteria\n")) ?? "";
  if (!/^- \[[ x]\] .+$/mu.test(acceptance)) {
    throw new Error("refined body needs an acceptance checkbox");
  }
}

function validateNoHandoff(text) {
  if (/^## (?:Implementation handoff|Step plan)\s*$/mu.test(text)) {
    throw new Error("refined body must not contain implementation handoff or plan sections");
  }
}

export function validateSpec(body) {
  const text = String(body ?? "").replaceAll("\r\n", "\n");
  if (!/^<!-- archon:spec kind=(?:feature|design|bug|chore) -->$/mu.test(text)) {
    throw new Error("refined body needs a supported archon:spec marker");
  }
  validateHeadings(text);
  validateAcceptance(text);
  validateNoHandoff(text);
  return text;
}

export function apply({ repository, issue, dir, dodGuard }, runGh = gh) {
  const selectedIssue = selection(repository, issue);
  const artifacts = realpathSync(dir);
  const file = join(artifacts, SPEC_FILE);
  const body = validateSpec(readFileSync(file, "utf8"));
  writeFileSync(file, body, "utf8");
  execFileSync(
    process.execPath,
    [join(dodGuard, "lib", "github-text-check.mjs"), "--kind=issueBody", `--file=${file}`],
    { encoding: "utf8", windowsHide: true, stdio: "pipe" },
  );
  runGh(["issue", "edit", selectedIssue, "--repo", repository, "--body-file", file], artifacts);
  const readback = JSON.parse(runGh([
    "issue", "view", selectedIssue, "--repo", repository, "--json", "body",
  ], artifacts));
  if (readback.body !== body) throw new Error(`GitHub did not read back the refined body for issue #${selectedIssue}`);
  return JSON.stringify({
    outcome: "advanced",
    blocked: "",
    unblocks_when: "",
    question: "",
    summary: `Issue #${selectedIssue} has a validated refined spec, applied and read back.`,
  });
}

runCli({
  url: import.meta.url,
  name: "refine-spec.mjs",
  commands: {
    prepare: prepareCommand,
    apply: (args) => apply({ ...args, dodGuard: args["dod-guard"] }),
  },
});

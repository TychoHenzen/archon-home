import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeManifest } from "../../archon-shared/mcp/scoped-files.mjs";
import { runCli } from "../../archon-shared/scripts/cli.mjs";

const SPEC_FILE = "refined-spec.md";
const INPUT_FILE = "refinement-input.json";
const REQUEST_FILE = "addressed-refine-request.json";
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

function refineRequestAction({ dodGuard, repository, issue, action, comments }) {
  const script = join(dodGuard, "skills", "refine-backlog-item", "scripts", "refine-request.mjs");
  const args = [
    script,
    `--action=${action}`,
    `--repository=${repository}`,
    `--issue=${issue}`,
  ];
  if (comments !== undefined) args.push(`--comments=${comments.join(",")}`);
  return JSON.parse(execFileSync(process.execPath, args, { encoding: "utf8", windowsHide: true }));
}

export function prepare({ repository, issue, dir, repo, dodGuard }, runGh = gh, runRequestAction = refineRequestAction) {
  const selectedIssue = selection(repository, issue);
  const artifacts = realpathSync(dir);
  const checkout = realpathSync(repo);
  const guidance = realpathSync(dodGuard);
  const source = join(artifacts, INPUT_FILE);
  const otherIssues = join(artifacts, OTHER_ISSUES_FILE);
  const input = JSON.parse(runGh([
    "issue", "view", selectedIssue, "--repo", repository, "--json", "body,comments,labels",
  ], checkout));
  const requestResult = runRequestAction({
    dodGuard: guidance,
    repository,
    issue: selectedIssue,
    action: "list",
  });
  if (!requestResult.ok || !Array.isArray(requestResult.requests)) {
    throw new Error(`Could not read refine requests for issue #${selectedIssue}`);
  }
  input.refineRequests = requestResult.requests;
  writeFileSync(source, `${JSON.stringify(input, null, 2)}\n`, "utf8");
  const tracked = execFileSync("git", ["ls-files", "-z", "--cached"], {
    cwd: checkout, encoding: "utf8", windowsHide: true, maxBuffer: 4 * 1024 * 1024,
  }).split("\0").filter(Boolean);
  writeManifest(artifacts, "refine-files.json", {
    read: { checkout: { root: checkout, tracked }, dod_guard: guidance, other_issues: otherIssues, source },
    write: { spec: join(artifacts, SPEC_FILE), addressed_request: join(artifacts, REQUEST_FILE) },
  });
  return join(artifacts, INPUT_FILE);
}

export function prepareCommand(args, runGh = gh, runRequestAction = refineRequestAction) {
  return prepare({ ...args, dodGuard: args["dod-guard"] }, runGh, runRequestAction);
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

function addressedRequest(dir, input, runRequestAction, requestContext) {
  const file = join(dir, REQUEST_FILE);
  let selected;
  try {
    selected = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
  if (!Number.isSafeInteger(selected.commentId) || selected.commentId < 1) {
    throw new Error("addressed refine request must name a positive commentId");
  }
  const prepared = (input.refineRequests ?? []).find(({ commentId }) => commentId === selected.commentId);
  if (!prepared) throw new Error("addressed refine request was not present in the prepared issue input");
  const live = runRequestAction({ ...requestContext, action: "list" });
  if (!live.ok || !Array.isArray(live.requests)) {
    throw new Error(`Could not verify the live refine requests for issue #${requestContext.issue}`);
  }
  const current = live.requests.find(({ commentId }) => commentId === selected.commentId);
  if (!current) return { commentId: selected.commentId, alreadyCleared: true };
  if (current.reason !== prepared.reason) {
    throw new Error("addressed refine request no longer matches the prepared request");
  }
  return { commentId: selected.commentId, alreadyCleared: false };
}

export function apply({ repository, issue, dir, dodGuard }, runGh = gh, runRequestAction = refineRequestAction) {
  const selectedIssue = selection(repository, issue);
  const artifacts = realpathSync(dir);
  const file = join(artifacts, SPEC_FILE);
  const input = JSON.parse(readFileSync(join(artifacts, INPUT_FILE), "utf8"));
  const requestContext = { dodGuard, repository, issue: selectedIssue };
  const addressed = addressedRequest(artifacts, input, runRequestAction, requestContext);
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
  if (addressed && !addressed.alreadyCleared) {
    const cleared = runRequestAction({ ...requestContext, action: "clear", comments: [addressed.commentId] });
    if (!cleared.ok || cleared.requests.some(({ commentId }) => commentId === addressed.commentId)) {
      throw new Error(`GitHub did not clear addressed refine request ${addressed.commentId} for issue #${selectedIssue}`);
    }
  }
  return JSON.stringify({
    outcome: "advanced",
    blocked: "",
    unblocks_when: "",
    question: "",
    summary: !addressed
      ? `Issue #${selectedIssue} has a validated refined spec, applied and read back.`
      : `Issue #${selectedIssue} has a validated refined spec, applied and read back; refine request ${addressed.commentId} is clear.`,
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

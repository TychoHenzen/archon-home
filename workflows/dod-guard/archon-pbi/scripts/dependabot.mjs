// The merge queue's path for dependabot's pull requests. They link no issue,
// so no root on the Project stands for them and pick never takes one. When a
// tick's pick finds no root, this merges one of them instead: the oldest
// whose checks have all passed, through complete-pr's helper with
// --no-linked-issue, which waits for the required checks, merges at the
// verified head and deletes the branch.
//
// ASSUMPTION: a dependabot pull request needs no review-pr. It is a version
// bump with no PBI for review-pr to load, so its green required checks are
// the whole gate.
// ASSUMPTION: a dependabot pull request with a failed check, or one that
// conflicts with its base, is left alone and listed in the output. Nothing
// parks it, so taking it would fail again on every tick, and dependabot
// rebases a conflict itself.
//
// Every process goes through `run(file, args, options)`, which returns
// { status, stdout, stderr, timedOut }, so the tests drive it offline.
import { spawnSync } from "node:child_process";
import process from "node:process";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { dodGuardPath } from "../../archon-shared/scripts/dod-guard.mjs";
import { oneLine } from "./route.mjs";

// Each part starts with a letter or digit, so neither can read as an option or `..`.
const REPOSITORY = /^[A-Za-z0-9][\w-]*\/[A-Za-z0-9][\w.-]*$/u;
const SYNCED = /verified sync head ([0-9a-f]{40})/u;
const PASSED = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);
const PENDING = new Set(["PENDING", "EXPECTED"]);
const FIELDS = "number,title,headRefOid,isDraft,mergeable,mergeStateStatus,statusCheckRollup,createdAt";

const helper = () => dodGuardPath("skills", "complete-pr", "scripts", "complete-pr.mjs");

function jsonOf(stdout) {
  try {
    return JSON.parse(stdout);
  } catch {
    return null;
  }
}

// A check run reports status and conclusion, a commit status only state.
function checkResult(check) {
  const status = check.__typename === "StatusContext" ? null : check.status;
  const verdict = check.__typename === "StatusContext" ? check.state : check.conclusion;
  if (status ? status !== "COMPLETED" : PENDING.has(verdict)) {
    return "pending";
  }
  return PASSED.has(verdict) ? "passed" : "failed";
}

// Why `pull` cannot be merged on this tick, or "" when it can.
export function notReady(pull) {
  if (pull.isDraft) {
    return "it is a draft";
  }
  if (pull.mergeable === "CONFLICTING" || pull.mergeStateStatus === "DIRTY") {
    return "it conflicts with its base, which dependabot rebases itself";
  }
  const checks = pull.statusCheckRollup ?? [];
  if (checks.length === 0) {
    return "no check has reported on it yet";
  }
  const results = checks.map((check) => ({ name: check.name ?? check.context, result: checkResult(check) }));
  const failed = results.filter(({ result }) => result === "failed").map(({ name }) => name);
  if (failed.length > 0) {
    return `its checks failed: ${failed.join(", ")}`;
  }
  if (results.some(({ result }) => result === "pending")) {
    return "its checks are still running";
  }
  return "";
}

// The oldest pull request that can merge now, and why each one before it in
// age order cannot.
export function choose(pulls) {
  const skipped = [];
  for (const pull of [...pulls].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    const why = notReady(pull);
    if (!why) {
      return { pull, skipped };
    }
    skipped.push({ pull: pull.number, why });
  }
  return { pull: null, skipped };
}

function listPulls(run, repository) {
  const args = ["pr", "list", "-R", repository, "--author", "app/dependabot", "--state", "open", "--limit", "100", "--json", FIELDS];
  const { status, stdout, stderr } = run("gh", args);
  const pulls = status === 0 ? jsonOf(stdout) : null;
  if (!Array.isArray(pulls)) {
    throw new Error(`gh could not list dependabot's pull requests in ${repository}: ${oneLine(stderr, `exit ${status}`)}`);
  }
  return pulls;
}

function merge(run, { repository, pull, head }) {
  const args = [helper(), repository, String(pull), "--pushed-head", head, "--no-linked-issue"];
  const { status, stdout, stderr, timedOut } = run(process.execPath, args);
  const report = jsonOf(stdout);
  if (status === 0 && report) {
    return { merged: true, report };
  }
  const code = timedOut ? "timeout" : (report?.code ?? "unknown");
  return { merged: false, code, message: oneLine(report?.message ?? stderr, `exit ${status}`) };
}

// complete-pr syncs a branch that is behind its base once, then stops with
// branch_synced and the new head. That head needs nothing but its checks, so
// the merge is tried once more at it, and the helper waits for them.
function mergeOnce(run, inputs) {
  const first = merge(run, inputs);
  const synced = first.code === "branch_synced" ? SYNCED.exec(first.message)?.[1] : undefined;
  return synced ? merge(run, { ...inputs, head: synced }) : first;
}

// The output never uses `state`, `issue` or `roots`: daily-review reads those
// from every top-level node as the run's pick and its roots (run-nodes.mjs).
export function mergeDependabot({ repository, pickOnly = "false", run }) {
  if (!REPOSITORY.test(repository)) {
    throw new Error(`--repository must be owner/name, not ${repository}`);
  }
  const { pull, skipped } = choose(listPulls(run, repository));
  if (!pull) {
    const reason = skipped.length === 0 ? "dependabot has no open pull request" : "no dependabot pull request can merge now";
    return { outcome: "none", pull: null, reason, skipped };
  }
  const named = `#${pull.number} (${pull.title})`;
  if (pickOnly === "true") {
    return { outcome: "preview", pull: pull.number, reason: `would merge ${named}`, skipped };
  }
  const result = mergeOnce(run, { repository, pull: pull.number, head: pull.headRefOid });
  if (result.merged) {
    const sha = String(result.report.mergeCommitSha ?? "").slice(0, 7);
    return { outcome: "merged", pull: pull.number, reason: `merged ${named}${sha ? ` as ${sha}` : ""}`, skipped };
  }
  return { outcome: "stopped", pull: pull.number, reason: `complete-pr stopped on ${named} with ${result.code}: ${result.message}`, skipped };
}

function spawn(file, args, { timeout } = {}) {
  const result = spawnSync(file, args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout });
  // A process killed at the timeout has no status and an empty stderr.
  const timedOut = result.error?.code === "ETIMEDOUT";
  return { status: result.status ?? 2, stdout: result.stdout ?? "", stderr: result.stderr || String(result.error ?? ""), timedOut };
}

runCli({
  url: import.meta.url,
  name: "dependabot.mjs",
  required: ["repository"],
  commands: {
    merge: ({ repository, "pick-only": pickOnly }) => JSON.stringify(mergeDependabot({ repository, pickOnly, run: spawn })),
  },
});

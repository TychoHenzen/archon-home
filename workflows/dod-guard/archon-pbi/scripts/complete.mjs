// The merge stage of an ordinary-path pull request, run by a script instead
// of a session. complete-pr's helpers already do the whole merge: the proof
// sorts the ticket, and complete-pr.mjs readies the draft, waits for the
// required checks, merges at the verified head, confirms the issue and
// deletes the branch. The merge queue's session only ran them in order: in
// its record up to 2026-11-30, 24 picks made 24 merges and the session never
// held one back. A structured ticket, or one the proof refuses, still goes to
// that session, which follows complete-pr's SKILL.md.
//
// Every process goes through `run(file, args)`, which returns
// { status, stdout, stderr }, so the tests drive the stage offline.
import { spawnSync } from "node:child_process";
import process from "node:process";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { dodGuardPath } from "../../archon-shared/scripts/dod-guard.mjs";
import { oneLine } from "./route.mjs";

const SHA = /^[0-9a-f]{40}$/u;
const PULL = /^[1-9]\d*$/u;
// Each part starts with a letter or digit, so neither can read as an option or `..`.
const REPOSITORY = /^[A-Za-z0-9][\w-]*\/[A-Za-z0-9][\w.-]*$/u;
const SYNCED = /verified sync head ([0-9a-f]{40})/u;

// Stops another stage owns. The stage is still "advanced": the next route
// reads GitHub and sends the root to conflict triage or the check repair
// (assess.md conditions 2 and 6).
const ROUTED = new Set(["merge_conflict", "required_check_failed"]);

const helper = (script) => dodGuardPath("skills", "complete-pr", "scripts", script);

function jsonOf(stdout) {
  try {
    return JSON.parse(stdout);
  } catch {
    return null;
  }
}

function blocked(blockedText, unblocksWhen, summary) {
  return { route: "merged", outcome: "blocked", blocked: blockedText, unblocks_when: unblocksWhen, summary };
}

function advanced(summary) {
  return { route: "merged", outcome: "advanced", blocked: "", unblocks_when: "", summary };
}

// ordinary-proof.mjs: exit 0 ordinary, 3 structured, 1 refused, 2 a failed read.
export function sortTicket(run, { repository, pr, head }) {
  const args = [helper("ordinary-proof.mjs"), `--repository=${repository}`, `--pull=${pr}`, `--head-sha=${head}`];
  const { status, stdout, stderr } = run(process.execPath, args);
  const proof = jsonOf(stdout);
  if (status === 0 && proof?.outcome === "ordinary") {
    return { path: "ordinary" };
  }
  if (status === 3 || status === 1) {
    const why = status === 3 ? `structured (${(proof?.markers ?? []).join(", ")})` : `refused: ${(proof?.reasons ?? []).join("; ")}`;
    return { path: "session", reason: `ordinary-proof sorted #${pr} ${why}` };
  }
  return { path: "failed", reason: `ordinary-proof could not read #${pr}: ${oneLine(stderr, `exit ${status}`)}` };
}

function merge(run, { repository, pr, head }) {
  const args = [helper("complete-pr.mjs"), repository, String(pr), "--pushed-head", head, "--ordinary"];
  const { status, stdout, stderr } = run(process.execPath, args);
  const report = jsonOf(stdout);
  if (status === 0 && report) {
    return { merged: true, report };
  }
  const code = report?.code ?? "unknown";
  return { merged: false, code, message: oneLine(report?.message ?? stderr, `exit ${status}`), recovery: report?.recovery ?? "" };
}

// The helper syncs a branch that is behind its base once, then stops with
// branch_synced and the new head, which has no proof yet. An ordinary ticket
// needs only the proof again at that head, so the stage reruns both once.
function mergeOnce(run, inputs) {
  const first = merge(run, inputs);
  const synced = first.code === "branch_synced" ? SYNCED.exec(first.message)?.[1] : undefined;
  if (!synced) {
    return first;
  }
  const again = { ...inputs, head: synced };
  const sorted = sortTicket(run, again);
  if (sorted.path !== "ordinary") {
    return { merged: false, code: "branch_synced", message: `${first.message} ${sorted.reason ?? ""}`.trim(), recovery: "" };
  }
  return merge(run, again);
}

function stageOf(result, pr) {
  if (result.merged) {
    const sha = String(result.report.mergeCommitSha ?? "").slice(0, 7);
    return advanced(`complete-pr merged #${pr}${sha ? ` as ${sha}` : ""}.`);
  }
  if (ROUTED.has(result.code) || result.code === "branch_synced") {
    return advanced(`${result.code}: ${result.message}`);
  }
  return blocked(
    `complete-pr stopped on #${pr} with ${result.code}: ${result.message}`,
    oneLine(result.recovery, "Someone reads the stop in the run's log and clears its cause."),
    `${result.code}: ${result.message}`,
  );
}

export function complete({ repository, pr, head, run }) {
  if (!(REPOSITORY.test(repository) && PULL.test(String(pr)) && SHA.test(head))) {
    throw new Error(`complete needs owner/name, a pull request number and a full head sha; got ${repository} ${pr} ${head}`);
  }
  const sorted = sortTicket(run, { repository, pr, head });
  if (sorted.path === "session") {
    return { route: "session", outcome: "advanced", blocked: "", unblocks_when: "", summary: sorted.reason };
  }
  if (sorted.path === "failed") {
    return blocked(sorted.reason, "GitHub answers the read again; the next run retries.", sorted.reason);
  }
  return stageOf(mergeOnce(run, { repository, pr, head }), pr);
}

function spawn(file, args) {
  const result = spawnSync(file, args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  return { status: result.status ?? 2, stdout: result.stdout ?? "", stderr: result.stderr ?? String(result.error ?? "") };
}

runCli({
  url: import.meta.url,
  name: "complete.mjs",
  required: ["repository", "pr", "head"],
  commands: {
    run: ({ repository, pr, head }) => JSON.stringify(complete({ repository, pr, head, run: spawn })),
  },
});

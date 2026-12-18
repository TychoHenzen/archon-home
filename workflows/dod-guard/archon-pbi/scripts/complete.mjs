// The merge stage of an ordinary-path pull request, run by a script instead
// of a session. complete-pr's helpers already do the whole merge: the proof
// sorts the ticket, and complete-pr.mjs readies the draft, waits for the
// required checks, merges at the verified head, confirms the issue and
// deletes the branch. The merge queue's session only ran them in order: in
// its record up to 2026-11-30, 24 picks made 24 merges and the session never
// held one back. A structured ticket, or one the proof refuses, still goes to
// that session, which follows complete-pr's SKILL.md. So does a merge with a
// direction waiting on the issue (the owner's answer, the resolver's follow-up
// or a retry note): only the session reads a direction (#157).
//
// Before that session, the stage waits for the required checks at the head
// itself. The session's first job is that same wait, which it polls through
// its own tool calls, each a model turn; a wait here costs none, so the
// session finds the checks finished.
//
// Every process goes through `run(file, args, options)`, which returns
// { status, stdout, stderr }, so the tests drive the stage offline.
import { spawnSync } from "node:child_process";
import process from "node:process";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { dodGuardPath } from "../../archon-shared/scripts/dod-guard.mjs";
import { waitingDirection } from "./directions.mjs";
import { oneLine } from "./route.mjs";

const SHA = /^[0-9a-f]{40}$/u;
const PULL = /^[1-9]\d*$/u;
// Each part starts with a letter or digit, so neither can read as an option or `..`.
const REPOSITORY = /^[A-Za-z0-9][\w-]*\/[A-Za-z0-9][\w.-]*$/u;
const SYNCED = /verified sync head ([0-9a-f]{40})/u;
// ASSUMPTION: a pull request's required checks finish within 40 minutes of
// its draft. Past that the session waits as it did before this wait existed,
// and the merge node's own 90-minute limit still leaves it room.
const CHECKS_WAIT_MS = 40 * 60 * 1000;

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
    const markers = (proof?.markers ?? []).join(", ");
    const why = status === 3 ? `structured (${markers})` : `refused: ${(proof?.reasons ?? []).join("; ")}`;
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
  const message = oneLine(report?.message ?? stderr, `exit ${status}`);
  return { merged: false, code, message, recovery: report?.recovery ?? "" };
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
    const message = `${first.message} ${sorted.reason ?? ""}`.trim();
    return { merged: false, code: "branch_synced", message, recovery: "" };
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

// Waits for the required checks at the head, as complete-pr's own "Wait for
// required checks" does, and says how the wait ended. Whatever it ended on,
// the session still runs and reads the checks itself: a stuck run or a
// glitched job is the session's to handle.
export function waitForChecks(run, { repository, head }) {
  const args = [
    helper("wait-required-checks.mjs"),
    `--repo=${repository}`,
    `--head-sha=${head}`,
    "--queue-limit-minutes=30",
  ];
  const { status, stdout, stderr, timedOut } = run(process.execPath, args, { timeout: CHECKS_WAIT_MS });
  const result = jsonOf(stdout)?.result;
  const at = head.slice(0, 7);
  if (timedOut) {
    return `The wait for the required checks at ${at} stopped after ${CHECKS_WAIT_MS / 60000} minutes with no result.`;
  }
  if (result) {
    return `The wait for the required checks at ${at} ended ${result}.`;
  }
  return `The wait for the required checks at ${at} ended with no result: ${oneLine(stderr, `exit ${status}`)}.`;
}

// `directed` is why a direction waiting on the issue sends the merge to the
// session (directions.mjs waitingDirection), or "" when none waits. The
// script's merge reads no comment, so it would mark the direction used
// without following it: the session follows it, and settle marks it used
// after that.
export function complete({ repository, pr, head, run, directed = "" }) {
  if (!(REPOSITORY.test(repository) && PULL.test(String(pr)) && SHA.test(head))) {
    const got = `${repository} ${pr} ${head}`;
    throw new Error(`complete needs owner/name, a pull request number and a full head sha; got ${got}`);
  }
  if (directed) {
    const waited = waitForChecks(run, { repository, head });
    return { route: "session", outcome: "advanced", blocked: "", unblocks_when: "", summary: `${directed}. ${waited}` };
  }
  const sorted = sortTicket(run, { repository, pr, head });
  if (sorted.path === "session") {
    const waited = waitForChecks(run, { repository, head });
    const summary = `${sorted.reason}. ${waited}`;
    return { route: "session", outcome: "advanced", blocked: "", unblocks_when: "", summary };
  }
  if (sorted.path === "failed") {
    return blocked(sorted.reason, "GitHub answers the read again; the next run retries.", sorted.reason);
  }
  return stageOf(mergeOnce(run, { repository, pr, head }), pr);
}

function spawn(file, args, { timeout } = {}) {
  const result = spawnSync(file, args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout });
  // A process killed at the timeout has no status and an empty stderr.
  const timedOut = result.error?.code === "ETIMEDOUT";
  const stderr = result.stderr || String(result.error ?? "");
  return { status: result.status ?? 2, stdout: result.stdout ?? "", stderr, timedOut };
}

// The merge node's `run`: its flags, of which --answer, --follow-up and
// --retry-note name the comments of the directions waiting on the issue, and
// --rerouted the resolver's send-back to the merge (0 for none). `run` stands in for spawn in the tests.
export function runCommand(args, run = spawn) {
  const { repository, pr, head } = args;
  return JSON.stringify(complete({ repository, pr, head, run, directed: waitingDirection(args) }));
}

runCli({
  url: import.meta.url,
  name: "complete.mjs",
  required: ["repository", "pr", "head"],
  commands: { run: (args) => runCommand(args) },
});

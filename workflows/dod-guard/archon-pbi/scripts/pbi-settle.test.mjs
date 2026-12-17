import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { git, scratch } from "../../archon-shared/scripts/testing.mjs";
import { beginStep } from "./open-step.mjs";
import { actCommand } from "./pbi-settle.mjs";
import { taskRepo } from "./testing/pbi-cli.mjs";
import { limitedRun, pbiIn, pick } from "./testing/pbi-run.mjs";

// Writes the joined step where the settle node puts it, and returns its path.
function stepFile(dir, joined) {
  const file = join(dir, "step.json");
  writeFileSync(file, JSON.stringify(joined));
  return file;
}

test("settle leaves a root the usage limit stopped unparked and out of the history, keeping its leftovers", (t) => {
  const { repo } = taskRepo(t);
  const bare = join(scratch(t, "pbi-settle-bare-"), "remote.git");
  git(repo, ["init", "-q", "--bare", bare]);
  git(repo, ["remote", "add", "origin", bare]);
  writeFileSync(join(repo, "a.txt"), "half done\n");
  const dir = scratch(t, "pbi-settle-");
  const history = join(dir, "history.json");
  const joined = { start: { outcome: "ready" }, tasks: null, finish: null };
  const step = stepFile(dir, { pick: pick("next-ticket"), ...joined });
  const args = ["settle", `--step=${step}`, `--history=${history}`, "--repository=o/r", `--repo=${repo}`];
  const result = pbiIn(args, repo, limitedRun(t));
  assert.equal(result.status, 0, result.stderr);
  const settled = JSON.parse(result.stdout);
  assert.equal(settled.parked, false);
  assert.match(settled.waiting, /^task__task-small hit the provider's usage or rate limit, which resets at /u);
  const at = /; its leftovers are kept as (\w+) on (kept\/3-\w+)$/u;
  const [, sha, on] = at.exec(settled.waiting) ?? assert.fail(settled.waiting);
  assert.equal(existsSync(history), false);
  assert.equal(git(repo, ["status", "--porcelain"]), "");
  assert.equal(git(bare, ["rev-parse", `refs/heads/${on}`]), sha);
});

test("settle hands a stop to the resolver with the reroutes this run has left for the root", (t) => {
  const { repo } = taskRepo(t);
  const dir = scratch(t, "pbi-settle-left-");
  const history = join(dir, "history.json");
  const sent = (issue) => ({ issue, owner: "refine", note: "n", reason: "r", followed: true });
  writeFileSync(join(dir, "reroutes.json"), JSON.stringify([sent(3), sent(9)]));
  const submit = { outcome: "blocked", blocked: "The handoff is stale.", unblocks_when: "Rebuild it.", summary: "s", question: "" };
  const step = stepFile(dir, { pick: pick("submit-draft-pr"), submit });
  const args = ["settle", "--queue=build", `--step=${step}`, `--history=${history}`, "--repository=o/r", `--repo=${repo}`];
  const { LOG_DIR: _logs, WORKFLOW_ID: _run, ...env } = process.env;
  const result = pbiIn(args, repo, env);
  assert.equal(result.status, 0, result.stderr);
  const settled = JSON.parse(result.stdout);
  assert.deepEqual([settled.decision, settled.issue, settled.reroutes_left], ["resolve", 3, "1"]);
  assert.equal(settled.blocked, "The handoff is stale.");
  assert.equal("ask" in settled, false);
});

// The record of the step a checkout begins (open-step.mjs), which a resumed run
// reads to tell its own unfinished step from anything else (#206).
const RECORD = "open-step.json";

function settleWithRecord(t, { dirty }) {
  const { repo } = taskRepo(t);
  const dir = scratch(t, "pbi-settle-record-");
  beginStep(dir, { issue: 3, owner: "submit-draft-pr", branch: "codex/3-x" });
  if (dirty) {
    writeFileSync(join(repo, "a.txt"), "half done\n");
  }
  const submit = { outcome: "blocked", blocked: "The handoff is stale.", unblocks_when: "Rebuild it.", summary: "s", question: "" };
  const step = stepFile(dir, { pick: pick("submit-draft-pr"), submit });
  const args = ["settle", "--queue=build", `--step=${step}`, `--history=${join(dir, "history.json")}`];
  const { LOG_DIR: _logs, WORKFLOW_ID: _run, ...env } = process.env;
  const result = pbiIn([...args, "--repository=o/r", `--repo=${repo}`], repo, env);
  return { dir, result };
}

test("settle takes the record of the step it settled away, so a resumed run finds no unfinished step", (t) => {
  const { dir, result } = settleWithRecord(t, { dirty: false });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(join(dir, RECORD)), false);
});

test("settle keeps the record when it cannot save what the stage left, so the next switch still can", (t) => {
  const { dir, result } = settleWithRecord(t, { dirty: true });
  assert.notEqual(result.status, 0);
  assert.equal(existsSync(join(dir, RECORD)), true);
});

test("settle tells the resolver a stopped review has no reroutes left, even on its first stop", (t) => {
  const { repo } = taskRepo(t);
  const dir = scratch(t, "pbi-settle-review-");
  const history = join(dir, "history.json");
  const review = { outcome: "blocked", blocked: "review-pr stopped at verify", unblocks_when: "u", summary: "s" };
  const step = stepFile(dir, { pick: pick("review-pr"), review });
  const args = ["settle", "--queue=merge", `--step=${step}`, `--history=${history}`, "--repository=o/r", `--repo=${repo}`];
  const { LOG_DIR: _logs, WORKFLOW_ID: _run, ...env } = process.env;
  const result = pbiIn(args, repo, env);
  assert.equal(result.status, 0, result.stderr);
  const settled = JSON.parse(result.stdout);
  assert.deepEqual([settled.decision, settled.issue, settled.reroutes_left], ["resolve", 3, "0"]);
});

// A stop report longer than a Windows command line, which is 32,767 characters.
const longReport = () =>
  "The build stopped because the gate run failed on the render check. "
    .repeat(320)
    .trim();

// E2: settle reads the step from the run's folder, records it and hands it on.
test("settle hands a 40,000-character step in a file to the resolver", (t) => {
  const { repo } = taskRepo(t);
  const dir = scratch(t, "pbi-settle-long-");
  const history = join(dir, "history.json");
  const report = longReport();
  const submit = {
    outcome: "blocked",
    blocked: report,
    unblocks_when: "Rebuild it.",
    summary: report,
    question: "",
  };
  const step = stepFile(dir, { pick: pick("submit-draft-pr"), submit });
  assert.ok(readFileSync(step, "utf8").length > 40_000);
  const flags = [`--history=${history}`, "--repository=o/r", `--repo=${repo}`];
  const args = ["settle", "--queue=build", `--step=${step}`, ...flags];
  const { LOG_DIR: _logs, WORKFLOW_ID: _run, ...env } = process.env;
  const result = pbiIn(args, repo, env);
  assert.equal(result.status, 0, result.stderr);
  const settled = JSON.parse(result.stdout);
  assert.deepEqual(
    [settled.decision, settled.issue, settled.blocked, settled.summary],
    ["resolve", 3, report, report],
  );
  const recorded = JSON.parse(readFileSync(history, "utf8"));
  assert.deepEqual(
    recorded.map(({ issue, owner, outcome }) => [issue, owner, outcome]),
    [[3, "submit-draft-pr", "blocked"]],
  );
  const saved = readFileSync(join(dir, "settled.json"), "utf8");
  assert.deepEqual(JSON.parse(saved), settled);
});

// E1: act reads the settled stop from the run's folder, not its command line.
test("act carries out a hold on a 40,000-character stop in a file", (t) => {
  const dir = scratch(t, "pbi-act-long-");
  const report = longReport();
  const words = { blocked: report, unblocks_when: "u", summary: report };
  const step = { issue: 3, owner: "next-ticket", outcome: "blocked", ...words };
  const stage = "next-ticket (the build)";
  const stop = { decision: "resolve", step, parked: false, issue: 3, stage };
  const rest = { note: "", owners: "refine", question: "" };
  const settled = JSON.stringify({ ...stop, ...words, ...rest });
  assert.ok(settled.length > 40_000);
  writeFileSync(join(dir, "settled.json"), settled);
  const reason =
    "The render check fails on main too, so the root waits for the next run.";
  const empty = { owner: "", note: "", waits_on: "", moves_to: "" };
  const answer = { act: "hold", ...empty, question: "", reason };
  writeFileSync(join(dir, "resolved.json"), JSON.stringify(answer));
  const parked = [];
  const park = (request) => {
    parked.push(request);
    return { ok: true, problem: null, parked: [request] };
  };
  const options = { queue: "build", repository: "o/r", dir, repo: dir };
  const result = actCommand(options, { park, retried: () => false });
  assert.equal(result.code, 0);
  const acted = JSON.parse(result.out);
  assert.deepEqual(
    [acted.parked, acted.rerouted, acted.asked, acted.problem],
    [true, false, false, ""],
  );
  assert.deepEqual(
    parked.map(({ action, repository, issue }) => [action, repository, issue]),
    [["park", "o/r", 3]],
  );
  assert.ok(parked[0].blocked.endsWith(reason), parked[0].blocked);
});

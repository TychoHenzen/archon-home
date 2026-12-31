import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { git, scratch } from "../../archon-shared/scripts/testing.mjs";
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
  const submit = {
    outcome: "blocked",
    blocked: "The handoff is stale.",
    unblocks_when: "Rebuild it.",
    summary: "s",
    question: "",
  };
  const step = stepFile(dir, { pick: pick("submit-draft-pr"), submit });
  const args = [
    "settle",
    "--queue=build",
    `--step=${step}`,
    `--history=${history}`,
    "--repository=o/r",
    `--repo=${repo}`,
  ];
  const { LOG_DIR: _logs, WORKFLOW_ID: _run, ...env } = process.env;
  const result = pbiIn(args, repo, env);
  assert.equal(result.status, 0, result.stderr);
  const settled = JSON.parse(result.stdout);
  assert.deepEqual([settled.decision, settled.issue, settled.reroutes_left], ["resolve", 3, "1"]);
  assert.equal(settled.blocked, "The handoff is stale.");
  assert.equal("ask" in settled, false);
});

test("settle gives the resolver a retry target when review planning stops with no reroutes left", (t) => {
  const { repo } = taskRepo(t);
  const dir = scratch(t, "pbi-settle-review-");
  const history = join(dir, "history.json");
  const review = {
    outcome: "blocked",
    blocked: "the plan was refused 2 times: The review plan's scanner lists are refused;",
    unblocks_when: "u",
    summary: "s",
  };
  const step = stepFile(dir, { pick: { ...pick("review-pr"), pull_request: 88 }, review });
  const args = [
    "settle",
    "--queue=merge",
    `--step=${step}`,
    `--history=${history}`,
    "--repository=o/r",
    `--repo=${repo}`,
  ];
  const { LOG_DIR: _logs, WORKFLOW_ID: _run, ...env } = process.env;
  const result = pbiIn(args, repo, env);
  assert.equal(result.status, 0, result.stderr);
  const settled = JSON.parse(result.stdout);
  assert.deepEqual([settled.decision, settled.issue, settled.reroutes_left], ["resolve", 3, "0"]);
  assert.deepEqual(settled.reviewTarget, { number: 88, head: git(repo, ["rev-parse", "HEAD"]) });
});

test("settle records a failed spec refinement and its original Archon error", (t) => {
  const { repo } = taskRepo(t);
  const dir = scratch(t, "pbi-settle-refine-failed-");
  const logs = scratch(t, "pbi-settle-refine-failed-logs-");
  const history = join(dir, "history.json");
  const error = "provider rejected gpt-6.2-sol with model_not_found";
  const events = [
    { type: "workflow_start", workflow_name: "pbi-refine-work" },
    { type: "node_error", step: "root__refine-spec", error },
  ];
  writeFileSync(join(logs, "run-1.jsonl"), events.map((event) => `${JSON.stringify(event)}\n`).join(""));
  const joined = { pick: pick("refine"), spec: null, gate: null };
  const step = stepFile(dir, joined);
  const env = { ...process.env, LOG_DIR: logs, WORKFLOW_ID: "run-1" };
  const result = pbiIn(
    ["settle", "--queue=refine", `--step=${step}`, `--history=${history}`, "--repository=o/r", `--repo=${repo}`],
    repo,
    env,
  );
  assert.equal(result.status, 0, result.stderr);
  const settled = JSON.parse(result.stdout);
  assert.deepEqual([settled.decision, settled.step.outcome], ["resolve", "blocked"]);
  assert.equal(settled.step.blocked, `refine-spec failed: ${error}`);
  assert.equal(JSON.parse(readFileSync(history, "utf8"))[0].blocked, `refine-spec failed: ${error}`);
});

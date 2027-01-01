import assert from "node:assert/strict";
import { join } from "node:path";
import process from "node:process";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { actCommand } from "./pbi-settle.mjs";
import { taskRepo } from "./testing/pbi-cli.mjs";
import { pbiIn, pick } from "./testing/pbi-run.mjs";

const longReport = () =>
  "The build stopped because the gate run failed on the render check. "
    .repeat(320)
    .trim();

function stepFile(dir, joined) {
  const file = join(dir, "step.json");
  writeFileSync(file, JSON.stringify(joined));
  return file;
}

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

test("act carries out a hold on a 40,000-character stop in a file", (t) => {
  const dir = scratch(t, "pbi-act-long-");
  const report = longReport();
  const words = { blocked: report, unblocks_when: "u", summary: report };
  const step = { issue: 3, owner: "next-ticket", outcome: "blocked", ...words };
  const stage = "next-ticket (the build)";
  const stop = { decision: "resolve", reviewTarget: null, step, parked: false, issue: 3, stage };
  const rest = { note: "", owners: "refine", question: "" };
  const settled = JSON.stringify({ ...stop, ...words, ...rest });
  assert.ok(settled.length > 40_000);
  writeFileSync(join(dir, "settled.json"), settled);
  const reason = "The render check fails on main too, so the root waits for the next run.";
  const answer = { act: "hold", owner: "", note: "", waits_on: "", moves_to: "", question: "", reason };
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
  assert.match(parked[0].blocked, /^The workflow held this issue without asking anyone/u);
  assert.ok(parked[0].blocked.endsWith(reason), parked[0].blocked);
});

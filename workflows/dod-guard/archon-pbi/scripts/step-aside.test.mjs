// #267, E1: a worker run whose checkout finds the issue's branch held by another
// live run of the same issue steps aside. It ends without failing, counts no
// stop, hold or park on the issue, names the other run, and leaves that run's
// worktree and branch alone.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { git, scratch } from "../../archon-shared/scripts/testing.mjs";
import { ASIDE_FILE } from "./aside.mjs";
import { checkoutBranch } from "./branch.mjs";
import { settleRoot } from "./pbi-close.mjs";
import { routeOf } from "./pbi-route.mjs";
import { issueBranch } from "./testing/origin.mjs";
import { pbiIn, pick } from "./testing/pbi-run.mjs";

const BRANCH = "codex/3-fix-the-queue";
const OWN = "run-resumed";
const HOLDER = "run-fresh";

// A live merge run of issue `issue`, working in `path`.
const liveRun = (path, { id = HOLDER, issue = "3", status = "running", workflow = "pbi-merge-work" } = {}) => ({
  id,
  workflow_name: workflow,
  status,
  working_path: path,
  metadata: { inputs: { issue } },
});

// The branch checked out in a worktree of its own, as the other run holds it,
// and the run's checkout, which has left it. `runs` is what Archon lists live.
function collision(t, runsFor) {
  const setup = issueBranch(t, BRANCH);
  git(setup.repo, ["switch", "-q", setup.base]);
  const worktree = join(scratch(t, "holder-"), "task-pbi-merge-work-191d7914");
  git(setup.repo, ["worktree", "add", "-q", worktree, BRANCH]);
  const runs = () => runsFor(worktree);
  const step = () => checkoutBranch(setup.repo, { branch: BRANCH, issue: 3, owner: "complete-pr", dir: setup.dir }, { runs });
  const previous = process.env.WORKFLOW_ID;
  process.env.WORKFLOW_ID = OWN;
  t.after(() => {
    if (previous === undefined) {
      delete process.env.WORKFLOW_ID;
    } else {
      process.env.WORKFLOW_ID = previous;
    }
  });
  return { ...setup, worktree, step };
}

test("E1: a branch another live run of the issue holds is not switched to, and that run is named", (t) => {
  const { repo, base, worktree, dir, step } = collision(t, (path) => [liveRun(path, { id: OWN }), liveRun(path)]);
  const before = git(worktree, ["rev-parse", "HEAD"]);
  const out = step();
  assert.equal(out.aside, HOLDER);
  assert.ok(out.note.includes(`run ${HOLDER}`) && out.note.includes(BRANCH), out.note);
  assert.equal(git(repo, ["branch", "--show-current"]), base);
  assert.equal(git(worktree, ["branch", "--show-current"]), BRANCH);
  assert.equal(git(worktree, ["rev-parse", "HEAD"]), before);
  assert.equal(git(worktree, ["status", "--porcelain"]), "");
  assert.equal(JSON.parse(readFileSync(join(dir, ASIDE_FILE), "utf8")).run, HOLDER);
});

test("E1: the run's next route stops, and close leaves the issue as it is with no hold or park", (t) => {
  const { dir, step } = collision(t, (path) => [liveRun(path)]);
  const { aside } = step();
  assert.equal(aside, HOLDER);
  const options = { queue: "merge", repository: "o/r", dir, issue: 3, history: join(dir, "history.json") };
  const queueOf = () => assert.fail("a run that stepped aside reads nothing of the Project");
  const routed = routeOf(options, { queueOf });
  assert.equal(routed.action, "stop");
  assert.ok(routed.reason.includes(HOLDER), routed.reason);
  writeFileSync(join(dir, "route.json"), JSON.stringify(routed));
  const parks = () => assert.fail("no hold or park is posted");
  const closed = settleRoot({ queue: "merge", repository: "o/r", dir, number: 3, past: [], max: 10 }, { queueOf, parks, failedOf: () => null });
  assert.equal(closed.code, 0);
  assert.equal(closed.fields.parked, false);
  assert.ok(closed.fields.reason.includes(HOLDER), closed.fields.reason);
});

test("E1: settle records no step for a run that stepped aside, so no stop is counted", (t) => {
  const { repo, dir, step } = collision(t, (path) => [liveRun(path)]);
  step();
  const stepFile = join(dir, "step.json");
  writeFileSync(stepFile, JSON.stringify({ pick: pick("complete-pr"), merge: null, complete: null }));
  const history = join(dir, "history.json");
  const args = ["settle", "--queue=merge", `--step=${stepFile}`, `--history=${history}`, "--repository=o/r", `--repo=${repo}`];
  const { LOG_DIR: _logs, WORKFLOW_ID: _run, ...env } = process.env;
  const result = pbiIn(args, repo, env);
  assert.equal(result.status, 0, result.stderr);
  const settled = JSON.parse(result.stdout);
  assert.deepEqual([settled.decision, settled.parked], ["none", false]);
  assert.equal(existsSync(history), false);
});

test("Keeps: a branch that a run which has ended left in its worktree still fails the switch", (t) => {
  const { step } = collision(t, () => []);
  assert.throws(step, /already (used by|checked out at)|is checked out/iu);
});

test("Keeps: a live run of another issue that works in that worktree is no holder", (t) => {
  const { step } = collision(t, (path) => [liveRun(path, { issue: "4" })]);
  assert.throws(step);
});

test("Keeps: a switch that no other worktree holds makes no call to Archon and says aside is empty", (t) => {
  const { repo, base, dir, switched } = issueBranch(t, BRANCH);
  git(repo, ["switch", "-q", base]);
  const runs = () => assert.fail("Archon is asked only when another worktree holds the branch");
  const out = checkoutBranch(repo, { branch: BRANCH, issue: 3, owner: "complete-pr", dir }, { runs });
  assert.equal(out.aside, "");
  assert.equal(git(repo, ["branch", "--show-current"]), BRANCH);
  assert.equal(existsSync(join(dir, ASIDE_FILE)), false);
  assert.equal(switched().aside, "");
});

test("pbi-step's stage nodes wait for a checkout that did not step aside", () => {
  const url = new URL("../../archon-pbi-step/pbi-step.yaml", import.meta.url);
  const text = readFileSync(fileURLToPath(url), "utf8").replaceAll("\r\n", "\n");
  const nodes = text.split("\n  - id: ").slice(1);
  const after = nodes.filter((node) => node.includes("depends_on: [checkout]"));
  assert.ok(after.length >= 6, `${after.length} nodes follow the checkout`);
  for (const node of after) {
    const id = node.split("\n")[0];
    assert.match(node, /\n {4}when: "[^\n]*&& \$checkout\.output\.aside == ''"\n/u, id);
  }
  const checkout = nodes.find((node) => node.startsWith("checkout\n"));
  assert.match(checkout, /output_format:\n {6}type: object\n {6}properties:\n {8}aside: \{ type: string \}/u);
});

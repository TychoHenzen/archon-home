// #227: every start of a stage that removes a leftover index.lock names the
// file, run the way the workflow runs it: the two build commands, the node
// before next-ticket's start, and the stops that come after a removal.
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git, scratch } from "../../archon-shared/scripts/testing.mjs";
import { branchFor } from "./issue-branch.mjs";
import { leaveLock } from "./testing/lock.mjs";
import { buildStart } from "./testing/lock-start.mjs";
import { runNode, yamlNode } from "./testing/nodes.mjs";
import { issueBranch } from "./testing/origin.mjs";

const BRANCH = "codex/3-fix-the-queue";
const STEP = "archon-pbi-step/pbi-step.yaml";
const removed = (lock) => `Removed the empty leftover lock file ${lock}`;

for (const script of ["tdd-cli.mjs", "plain-cli.mjs"]) {
  test(`E2: ${script} start past a leftover lock names the removed file in its summary`, (t) => {
    const { repo, lock, out } = buildStart(t, script);
    assert.equal(out.outcome, "ready", out.blocked);
    assert.equal(git(repo, ["branch", "--show-current"]), "codex/9-fix-a-thing");
    assert.equal(existsSync(lock), false);
    assert.ok(out.summary.includes(removed(lock)), out.summary);
  });

  test(`${script} start that stops after the removal still names the removed file`, (t) => {
    const { lock, out } = buildStart(t, script, { linkedProjectExit: 1 });
    assert.equal(out.outcome, "blocked");
    assert.ok(out.blocked.includes(removed(lock)), out.blocked);
  });
}

test("a switch refused after the removal still names the removed file", (t) => {
  const { repo, checkout } = issueBranch(t, BRANCH);
  git(repo, ["switch", "-q", "--detach"]);
  writeFileSync(join(repo, "stray.txt"), "x\n");
  const lock = leaveLock(repo);
  const result = checkout();
  assert.notEqual(result.status, 0);
  assert.ok(result.stderr.includes("the switch was refused"), result.stderr);
  assert.ok(result.stderr.includes(removed(lock)), result.stderr);
});

test("a build's switch that fails after the removal still names the removed file", (t) => {
  const { repo, base } = issueBranch(t, BRANCH);
  git(repo, ["push", "-q", "origin", `${base}:refs/heads/codex/9-one`, `${base}:refs/heads/codex/9-two`]);
  const lock = leaveLock(repo);
  assert.throws(
    () => branchFor(repo, { number: 9, title: "Fix a thing", keep: false, base }),
    (error) => error.message.startsWith("#9 has several branches") && error.message.includes(removed(lock)),
  );
});

test("the unlock node removes a leftover lock before next-ticket's start and names it", (t) => {
  const { repo } = issueBranch(t, BRANCH);
  const lock = leaveLock(repo);
  const done = runNode({ file: STEP, id: "unlock", substitutions: {}, dir: scratch(t, "unlock-"), cwd: repo });
  assert.equal(done.status, 0, done.stderr);
  assert.ok(done.stdout.includes("Removed the empty leftover lock file"), done.stdout);
  assert.equal(existsSync(lock), false);
  const [unlock, start] = ["unlock", "start"].map((id) => yamlNode(STEP, id));
  const when = (node) => node.split("\n").find((line) => line.trim().startsWith("when:"));
  assert.equal(when(unlock), when(start));
  assert.match(start, /depends_on: \[pick, unlock\]/u);
});

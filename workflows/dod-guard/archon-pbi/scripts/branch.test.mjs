// The switch to an issue branch that a stage left with commits GitHub lacks
// (#111): pbi-step's checkout node pushes what an earlier run stranded, or
// keeps it on a kept/ branch when GitHub's copy moved too.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { git } from "../../archon-shared/scripts/testing.mjs";
import { checkoutBranch } from "./branch.mjs";
import { commitFile, issueBranch, onGitHub } from "./testing/origin.mjs";

const BRANCH = "codex/3-fix-the-queue";
const headOf = (repo) => git(repo, ["rev-parse", "HEAD"]);

test("E1: review checkout resolves the selected pull request's exact head branch", (t) => {
  const shortened = "codex/320-a-correctable-review-plan-stop-gets-no-an";
  const actual = "codex/320-a-correctable-review-plan-stop-gets-no-retry-after-an";
  const { repo, origin, base, dir } = issueBranch(t, shortened);
  git(repo, ["branch", actual, shortened]);
  git(repo, ["push", "-q", "origin", `${actual}:refs/heads/${actual}`]);
  const head = onGitHub(origin, actual);
  git(repo, ["switch", "-q", base]);

  const result = checkoutBranch(repo, {
    branch: shortened, issue: 320, owner: "review-pr", dir, repository: "o/r", pullRequest: 325,
  }, {
    worktree: () => null,
    verifiedReviewTarget: (repository, number) => {
      assert.equal(repository, "o/r");
      assert.equal(number, 325);
      return { branch: actual, head };
    },
  });

  assert.equal(result.head, head);
  assert.equal(git(repo, ["branch", "--show-current"]), actual);
  assert.equal(git(repo, ["rev-parse", "HEAD"]), head);
  assert.equal(onGitHub(origin, actual), head);
});

test("E2: closed or unverified review pull requests stop before branch publication", (t) => {
  const { repo, origin, dir } = issueBranch(t, BRANCH);
  const remote = onGitHub(origin, BRANCH);
  commitFile(repo, "local-only.txt", "Local review branch commit");

  assert.throws(() => checkoutBranch(repo, {
    branch: BRANCH, issue: 3, owner: "review-pr", dir, repository: "o/r", pullRequest: 7,
  }, {
    verifiedReviewTarget: () => { throw new Error("pull request #7 is not open"); },
  }), /pull request #7 is not open/u);

  assert.equal(onGitHub(origin, BRANCH), remote);
});

test("Keeps: a local branch behind GitHub's still fast-forwards", (t) => {
  const { repo, moveOnGitHub, switched } = issueBranch(t, BRANCH);
  git(repo, ["switch", "-q", "--detach"]);
  const remote = moveOnGitHub();
  const out = switched();
  assert.deepEqual([out.head, out.pushed, out.kept], [remote, 0, ""]);
  assert.equal(out.note, "");
  assert.equal(git(repo, ["rev-parse", BRANCH]), remote);
});

test("Keeps: a branch this checkout never had comes from GitHub", (t) => {
  const { repo, origin, base, switched } = issueBranch(t, BRANCH);
  git(repo, ["switch", "-q", base]);
  git(repo, ["branch", "-q", "-D", BRANCH]);
  const out = switched();
  const remote = onGitHub(origin, BRANCH);
  assert.deepEqual([out.head, out.pushed, out.kept], [remote, 0, ""]);
  assert.equal(git(repo, ["branch", "--show-current"]), BRANCH);
});

test("Keeps: uncommitted paths stop the switch and stay in place", (t) => {
  const { repo, base, checkout } = issueBranch(t, BRANCH);
  git(repo, ["switch", "-q", base]);
  writeFileSync(join(repo, "stray.txt"), "x\n");
  const result = checkout();
  assert.equal(result.status, 2);
  const held = `The checkout held 1 changed file before the switch to ${BRANCH}, and no step of this run left it`;
  const why = `${held}, so the switch was refused and every file stays as it was: stray.txt.`;
  assert.ok(result.stderr.includes(why), result.stderr);
  assert.equal(readFileSync(join(repo, "stray.txt"), "utf8"), "x\n");
  assert.equal(git(repo, ["branch", "--show-current"]), base);
});

test("pbi-step's checkout node switches through branch.mjs", () => {
  const url = new URL("../../archon-pbi-step/pbi-step.yaml", import.meta.url);
  const yaml = readFileSync(fileURLToPath(url), "utf8");
  const text = yaml.replaceAll("\r\n", "\n");
  const start = text.indexOf("  - id: checkout\n");
  const node = text.slice(start, text.indexOf("  - id: ", start + 1));
  const run = 'node "$PACK_DIR/archon-pbi/scripts/branch.mjs" checkout';
  // Each pick field is assigned to a variable and the variable is quoted,
  // the form archon validate workflows accepts for a node output.
  assert.match(node, /\n\s+branch=\$pick\.output\.branch\n/u);
  assert.ok(node.includes(`${run} --branch="$branch" \\\n`));
  assert.match(node, /\n\s+issue=\$pick\.output\.issue\n/u);
  assert.match(node, /\n\s+owner=\$pick\.output\.owner\n/u);
  // The node records the step in the same pbi folder settle reads.
  const rest = [
    /\n\s+--issue="\$issue" --owner="\$owner"/u,
    /--pull_request="\$pull_request" \\\n\s+--dir="\$ARTIFACTS_DIR\/pbi"/u,
    /--repo="\$\(pwd\)" /u,
  ];
  assert.ok(rest.every((pattern) => pattern.test(node)));
  assert.match(node, /--repository="\$repository"\n/u);
});

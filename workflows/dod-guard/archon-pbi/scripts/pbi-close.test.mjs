import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { commitAll, git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { releaseBranch } from "./checkout.mjs";
import { setAside } from "./pbi-close.mjs";
import { pbi, pbiReport } from "./testing/pbi-cli.mjs";
import { limitedRun, pbiIn } from "./testing/pbi-run.mjs";

const picked = (fields) => JSON.stringify({ queue: "build", repository: "o/r", ...fields });

test("release keeps the delivery branch and its ignored file when the worker branch tracks that path", (t) => {
  const repo = initRepo(t, "pbi-close-preserve-");
  const file = join(repo, "cache.txt");
  writeFileSync(file, "worker branch contents\n");
  commitAll(repo);
  git(repo, ["branch", `archon/${basename(repo)}`]);
  git(repo, ["switch", "-q", "-c", "codex/5-x"]);
  git(repo, ["rm", "-q", "cache.txt"]);
  writeFileSync(join(repo, ".gitignore"), "cache.txt\n");
  commitAll(repo);
  writeFileSync(file, "retained ignored contents\n");

  assert.throws(() => releaseBranch(repo), /overwritten by checkout/u);
  assert.equal(git(repo, ["branch", "--show-current"]), "codex/5-x");
  assert.equal(readFileSync(file, "utf8"), "retained ignored contents\n");
  rmSync(file);
  assert.equal(releaseBranch(repo), "codex/5-x");
  assert.equal(git(repo, ["branch", "--show-current"]), `archon/${basename(repo)}`);
});

test("close lets the delivery branch go and leaves a run that stopped on its own alone, without reading GitHub", (t) => {
  const repo = initRepo(t, "pbi-close-repo-");
  writeFileSync(join(repo, "a.txt"), "a\n");
  writeFileSync(join(repo, "dirty.txt"), "clean\n");
  commitAll(repo);
  const owned = `archon/${basename(repo)}`;
  git(repo, ["switch", "-q", "-c", owned]);
  git(repo, ["switch", "-q", "-c", "codex/5-x"]);
  writeFileSync(join(repo, "delivery.txt"), "committed delivery\n");
  commitAll(repo, "delivery");
  const deliveryHead = git(repo, ["rev-parse", "HEAD"]);
  writeFileSync(join(repo, "a.txt"), "stashed edit\n");
  git(repo, ["stash", "push", "-q", "--include-untracked", "-m", "retained work"]);
  const stash = git(repo, ["stash", "list", "--format=%H"]);
  writeFileSync(join(repo, "dirty.txt"), "uncommitted work\n");
  const dir = scratch(t, "pbi-close-");
  writeFileSync(join(dir, "pick.json"), picked({ state: "picked", issue: 5, reason: "Todo" }));
  writeFileSync(join(dir, "route.json"), JSON.stringify({ action: "stop", issue: 5, reason: "#5 is complete" }));
  const result = pbi(["close", `--dir=${dir}`, "--max-steps=20"], repo);
  assert.equal(result.status, 0, result.stderr);
  const closed = {
    discoveries: 0,
    parked: false,
    issue: 5,
    reason: "#5 is complete",
    released: "codex/5-x",
    steps: [],
  };
  assert.deepEqual(JSON.parse(result.stdout), closed);
  assert.equal(git(repo, ["branch", "--show-current"]), owned);
  assert.equal(git(repo, ["rev-parse", "codex/5-x"]), deliveryHead);
  assert.equal(git(repo, ["stash", "list", "--format=%H"]), stash);
  assert.equal(readFileSync(join(repo, "dirty.txt"), "utf8"), "uncommitted work\n");
  const later = join(scratch(t, "pbi-close-later-"), "later");
  git(repo, ["worktree", "add", "-q", later, "codex/5-x"]);
  assert.equal(git(later, ["branch", "--show-current"]), "codex/5-x");
  assert.equal(JSON.parse(pbi(["close", `--dir=${dir}`, "--max-steps=20"], repo).stdout).released, "");
});

test("build and merge close preserve held reasons and failed steps while restoring the run branch", (t) => {
  const cases = [
    {
      reason: "#5 is complete",
      steps: [
        {
          issue: 5,
          owner: "next-ticket",
          outcome: "advanced",
          blocked: "",
          unblocks_when: "",
          summary: "Completed the build.",
        },
      ],
    },
    { reason: "issue #5 is held: the client check needs attention", steps: [] },
    {
      reason: "client test failed",
      steps: [
        {
          issue: 5,
          owner: "next-ticket",
          outcome: "blocked",
          blocked: "client test failed",
          unblocks_when: "The client test passes.",
          summary: "The client test failed.",
        },
      ],
    },
  ];
  for (const queue of ["build", "merge"]) {
    for (const item of cases) {
      const repo = initRepo(t, `pbi-close-${queue}-`);
      writeFileSync(join(repo, "a.txt"), "a\n");
      commitAll(repo);
      const owned = `archon/${basename(repo)}`;
      git(repo, ["switch", "-q", "-c", owned]);
      git(repo, ["switch", "-q", "-c", "codex/5-x"]);
      writeFileSync(join(repo, "delivery.txt"), "committed delivery\n");
      commitAll(repo, "delivery");
      const deliveryHead = git(repo, ["rev-parse", "HEAD"]);
      const dir = scratch(t, `pbi-close-${queue}-run-`);
      writeFileSync(join(dir, "pick.json"), picked({ queue, state: "picked", issue: 5, reason: "In Progress" }));
      writeFileSync(join(dir, "route.json"), JSON.stringify({ action: "stop", issue: 5, reason: item.reason }));
      writeFileSync(join(dir, "history.json"), JSON.stringify(item.steps));
      const result = pbi(["close", `--dir=${dir}`, "--max-steps=20"], repo);
      assert.equal(result.status, 0, result.stderr);
      const closed = JSON.parse(result.stdout);
      assert.equal(closed.reason, item.reason);
      assert.deepEqual(closed.steps, item.steps);
      assert.equal(closed.released, "codex/5-x");
      assert.equal(git(repo, ["rev-parse", "codex/5-x"]), deliveryHead);
      const later = join(scratch(t, `pbi-close-${queue}-later-`), "later");
      git(repo, ["worktree", "add", "-q", later, "codex/5-x"]);
      assert.equal(git(later, ["branch", "--show-current"]), "codex/5-x");
      assert.equal(git(repo, ["branch", "--show-current"]), owned);
    }
  }
});

test("close still reports the run when its branch will not let go, and fails so a person sees it", (t) => {
  const dir = scratch(t, "pbi-close-stuck-");
  writeFileSync(join(dir, "pick.json"), picked({ state: "picked", issue: 5, reason: "Todo" }));
  writeFileSync(join(dir, "route.json"), JSON.stringify({ action: "stop", issue: 5, reason: "#5 is complete" }));
  const result = pbi(["close", `--dir=${dir}`, "--max-steps=20"], dir);
  assert.equal(result.status, 1);
  const report = JSON.parse(result.stdout);
  assert.deepEqual({ ...report, problem: undefined }, {
    discoveries: 0,
    parked: false,
    issue: 5,
    reason: "#5 is complete",
    problem: undefined,
    released: "",
    steps: [],
  });
  assert.match(report.problem, /^branch release or run branch restoration failed: /u);
});

test("close reports a run that took no root, from pick.json or its absence", (t) => {
  const dir = scratch(t, "pbi-close-idle-");
  const none = JSON.parse(pbi(["close", `--dir=${dir}`, "--max-steps=20"], dir).stdout);
  const unchosen = {
    discoveries: 0,
    parked: false,
    issue: null,
    reason: "the run chose no root; its log says why",
    released: "",
    steps: [],
  };
  assert.deepEqual(none, unchosen);
  writeFileSync(join(dir, "pick.json"), picked({ state: "idle", issue: null, reason: "no root waits for the build queue" }));
  const idle = JSON.parse(pbi(["close", `--dir=${dir}`, "--max-steps=20"], dir).stdout);
  // Only roots.json keeps the pick's state; see report.
  assert.deepEqual([idle.state, idle.reason], [undefined, "idle: no root waits for the build queue"]);
  writeFileSync(join(dir, "pick.json"), picked({ state: "preview", issue: 7, reason: "Todo" }));
  const preview = JSON.parse(pbi(["close", `--dir=${dir}`, "--max-steps=20"], dir).stdout);
  assert.deepEqual([preview.parked, preview.issue, preview.reason], [false, 7, "preview: Todo"]);
});

const step = (issue, outcome) => ({ issue, owner: "refine", outcome, blocked: "", unblocks_when: "", summary: "" });

// E1, E2 and E3: a run takes one root and ends once that root leaves its
// queue. close says nothing about taking another, and report lists the root
// as the only one the run took.
test("close settles the run's one root, and report lists it as the only root the run took", (t) => {
  const left = [
    ["build", "#10 moved to the merge queue", "merge"],
    ["merge", "#10 is complete", "done"],
    ["refine", "#10 moved to the build queue", "build"],
  ];
  for (const [queue, reason, at] of left) {
    const dir = scratch(t, `pbi-close-one-${queue}-`);
    const put = (name, value) => writeFileSync(join(dir, name), value);
    put("history.json", JSON.stringify([step(10, "advanced")]));
    const taken = { queue, state: "picked", issue: 10, reason: "Todo" };
    put("pick.json", picked(taken));
    const stopped = { action: "stop", issue: 10, reason, at };
    put("route.json", JSON.stringify(stopped));
    const repo = initRepo(t, `pbi-close-one-${queue}-repo-`);
    const result = pbi(["close", `--dir=${dir}`, "--max-steps=3"], repo);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      discoveries: 0,
      parked: false,
      issue: 10,
      reason,
      released: "",
      steps: [step(10, "advanced")],
    });
    const report = pbiReport(dir).stdout;
    const only = { state: "picked", issue: 10, reason, roots: [10] };
    assert.deepEqual(JSON.parse(report), only, queue);
  }
});

test("report says so when the run closed no root", (t) => {
  const dir = scratch(t, "pbi-report-none-");
  assert.deepEqual(JSON.parse(pbiReport(dir).stdout), {
    state: "none",
    issue: null,
    reason: "the run took no root; its log says why",
    roots: [],
  });
  writeFileSync(join(dir, "pick.json"), picked({ queue: "refine", state: "idle", issue: null, reason: "no root waits" }));
  pbi(["close", `--dir=${dir}`, "--max-steps=3"], dir);
  const idle = JSON.parse(pbiReport(dir).stdout);
  assert.deepEqual([idle.state, idle.issue, idle.reason], ["idle", null, "idle: no root waits"]);
});

test("report drops the Project snapshots of a run that found nothing to do, and every other run keeps them", (t) => {
  const snapshots = ["snapshot.json", "annotated.json", join("reask", "snapshot.json"), join("reask", "annotated.json")];
  const files = [...snapshots, "pick.json"];
  const leftAfter = (prefix, roots) => {
    const dir = scratch(t, prefix);
    mkdirSync(join(dir, "reask"));
    for (const file of files) {
      writeFileSync(join(dir, file), "{}");
    }
    if (roots) {
      writeFileSync(join(dir, "roots.json"), JSON.stringify(roots));
    }
    const result = pbiReport(dir);
    assert.equal(result.status, 0, result.stderr);
    return files.filter((file) => existsSync(join(dir, file)));
  };
  const closed = (state, issue = null) => ({ state, issue, reason: `${state}: x` });
  assert.deepEqual(leftAfter("pbi-report-idle-", [closed("idle")]), ["pick.json"]);
  assert.deepEqual(leftAfter("pbi-report-busy-", [closed("busy"), closed("idle")]), ["pick.json"]);
  assert.deepEqual(leftAfter("pbi-report-took-", [closed("picked", 5), closed("idle")]), files);
  assert.deepEqual(leftAfter("pbi-report-preview-", [closed("preview", 7)]), files);
  assert.deepEqual(leftAfter("pbi-report-unclosed-", null), files);
});

test("setAside moves a root's posted discoveries once, so the next root starts with none", (t) => {
  const dir = scratch(t, "pbi-aside-");
  const folder = join(dir, "discoveries");
  mkdirSync(folder);
  writeFileSync(join(folder, "a.json"), "{}");
  setAside(folder, 5);
  assert.deepEqual([existsSync(folder), existsSync(join(dir, "discoveries-5", "a.json"))], [false, true]);
  mkdirSync(folder);
  setAside(folder, 5);
  assert.equal(existsSync(folder), true);
  setAside(join(dir, "none"), 6);
  assert.equal(existsSync(join(dir, "none-6")), false);
});

test("close refuses to run without the queue's step limit", (t) => {
  const dir = scratch(t, "pbi-close-max-");
  const result = pbi(["close", `--dir=${dir}`], dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /close needs --max-steps, the queue's step limit/u);
});

test("close leaves a root the usage limit stopped unparked and its discoveries to the resumed close, without reading GitHub", (t) => {
  const repo = initRepo(t, "pbi-close-limit-repo-");
  writeFileSync(join(repo, "a.txt"), "a\n");
  commitAll(repo);
  git(repo, ["switch", "-q", "-c", "codex/5-x"]);
  const dir = scratch(t, "pbi-close-limit-");
  writeFileSync(join(dir, "pick.json"), picked({ state: "picked", issue: 5, reason: "In Progress" }));
  writeFileSync(join(dir, "route.json"), JSON.stringify({ action: "next-ticket", issue: 5, reason: "In Progress" }));
  mkdirSync(join(dir, "discoveries"));
  writeFileSync(join(dir, "discoveries", "a.json"), JSON.stringify({ kind: "bug", summary: "found on the way" }));
  const result = pbiIn(["close", `--dir=${dir}`, "--max-steps=20"], repo, limitedRun(t));
  assert.equal(result.status, 0, result.stderr);
  const closed = JSON.parse(result.stdout);
  assert.deepEqual([closed.parked, closed.issue, closed.released, closed.discoveries], [false, 5, "codex/5-x", 0]);
  assert.match(closed.reason, /^task__task-small hit the provider's usage or rate limit, .*so the root stays unparked/u);
  assert.match(closed.reason, /; the run's discoveries post when the resumed run closes$/u);
});

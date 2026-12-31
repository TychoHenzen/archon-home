import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { fitCommand } from "./pbi-route.mjs";
import { writeFileSync } from "node:fs";
import { pbiFit } from "./testing/pbi-cli.mjs";

test("fit passes on an owner the queue runs and blocks one it never runs", (t) => {
  const cwd = scratch(t, "pbi-fit-");
  const inMerge = pbiFit(cwd, "complete-pr", ["--queue=merge"]);
  assert.equal(inMerge.status, 0, inMerge.stderr);
  assert.equal(JSON.parse(inMerge.stdout).owner, "complete-pr");
  const build = pbiFit(cwd, "complete-pr", ["--queue=build"]);
  const inBuild = JSON.parse(build.stdout);
  assert.equal(inBuild.owner, "blocked");
  assert.equal(inBuild.pull_request, 7);
  assert.match(inBuild.blocked, /picked the merge stage, which the build queue never runs\. Its reason: reviewed and clean/u);
});

// The owner wants one review, one fix pass, then the merge: a root whose pull
// request has its review and a later fix or merge commit goes to complete-pr,
// and review-pr is refused there in both queues.
// A spec build opens its own draft pull request, so once one is open the
// build never runs again: the merge queue takes the root from there.
test("fit refuses a spec build on a root whose pull request is open", (t) => {
  const cwd = scratch(t, "pbi-fit-");
  const fit = (build) => {
    const flags = ["--queue=build", `--build=${build}`];
    return JSON.parse(pbiFit(cwd, "next-ticket", flags).stdout);
  };
  for (const build of ["tdd", "plain"]) {
    const again = fit(build);
    assert.equal(again.owner, "blocked", build);
    assert.match(again.blocked, /^#5 is a spec built from its branch, and its pull request #7 is open/u);
  }
  assert.equal(fit("plan").owner, "next-ticket");
});

test("an admitted merge root cannot restart implementation after assess loses its PR", (t) => {
  const assess = join(scratch(t, "pbi-fit-"), "assessed.json");
  const fit = (queue, pull_request) => {
    writeFileSync(assess, JSON.stringify({ owner: "next-ticket", pull_request, reason: "branch not found" }));
    return JSON.parse(fitCommand({ queue, issue: "84", assess, reviewed: "false" }));
  };
  assert.equal(fit("merge", 0).owner, "blocked");
  assert.match(fit("merge", 0).blocked, /assess lost its identity/u);
  assert.equal(fit("merge", 87).owner, "next-ticket", "structured handoff repair still allowed");
  assert.equal(fit("build", 0).owner, "next-ticket", "new work still starts");
});

test("fit refuses a second review on a reviewed pull request and lets complete-pr through", (t) => {
  const cwd = scratch(t, "pbi-fit-");
  const fit = (queue, owner, reviewed) => {
    const flags = [`--queue=${queue}`, `--reviewed=${reviewed}`];
    return JSON.parse(pbiFit(cwd, owner, flags).stdout);
  };
  assert.equal(fit("merge", "complete-pr", true).owner, "complete-pr");
  for (const queue of ["build", "merge"]) {
    const again = fit(queue, "review-pr", true);
    assert.equal(again.owner, "blocked", queue);
    assert.match(again.blocked, /^#5's pull request #7 already has its one review-pr review, so the workflow runs no second one\./u);
  }
  assert.equal(fit("merge", "review-pr", false).owner, "review-pr", "the first review still runs");
  const early = fit("build", "review-pr", false);
  assert.equal(early.owner, "blocked", "the build queue stops at the draft pull request");
  assert.match(early.blocked, /picked the code review stage, which the build queue never runs/u);
});

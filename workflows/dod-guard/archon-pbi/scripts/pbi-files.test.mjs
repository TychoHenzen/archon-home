// pbi.mjs record and fit read what the node before them wrote from a file in
// the run's folder, not from their command line (archon-home #123), so a
// report over 40,000 characters (Windows refuses a command line over 32,767
// characters) still gets its result.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git, scratch } from "../../archon-shared/scripts/testing.mjs";
import { assessed, pbi, record, taskRepo } from "./testing/pbi-cli.mjs";

// E4
test("record records a 40,000-character report in a file", (t) => {
  const { repo, dir } = taskRepo(t);
  writeFileSync(join(repo, "a.txt"), "two\n");
  const sentence = "Changed a.txt and checked the gate after every edit. ";
  const summary = sentence.repeat(800).trim();
  const report = JSON.stringify({ outcome: "done", summary });
  assert.ok(report.length > 40_000);
  const result = record(repo, dir, report);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).outcome, "done");
  const saved = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
  const [task] = saved.tasks;
  assert.deepEqual([task.done, task.attempts[0].summary], [true, summary]);
  assert.equal(git(repo, ["log", "-1", "--format=%s"]), "fix: change a (#3)");
});

// E1
test("fit decides on a 40,000-character assessment in a file", (t) => {
  const cwd = scratch(t, "pbi-fit-long-");
  const sentence = "The reviewer found the build failing on the render check. ";
  const reason = sentence.repeat(700).trim();
  const file = assessed(cwd, "complete-pr", reason);
  assert.ok(readFileSync(file, "utf8").length > 40_000);
  const fit = (queue) =>
    pbi(["fit", "--issue=5", `--queue=${queue}`, `--assess=${file}`], cwd);
  const inMerge = fit("merge");
  assert.equal(inMerge.status, 0, inMerge.stderr);
  const kept = JSON.parse(inMerge.stdout);
  assert.deepEqual([kept.owner, kept.reason], ["complete-pr", reason]);
  const inBuild = fit("build");
  assert.equal(inBuild.status, 0, inBuild.stderr);
  const refused = JSON.parse(inBuild.stdout);
  assert.equal(refused.owner, "blocked");
  assert.ok(refused.blocked.endsWith(`Its reason: ${reason}`));
});

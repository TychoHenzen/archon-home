// #181: a `Keeps:` line that only GitHub's state can show, such as the upkeep
// issue's line about its `## Dependabot alerts` comment, is proved from a read
// of the issue's comments, so the draft pull request shows it ticked and the
// merge check finds nothing unticked. A line about what the code does is still
// proved only by a passing test.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { commitAll, git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { filedLedger } from "../../archon-pbi-upkeep-queue/scripts/texts.mjs";
import { proveKeeps } from "./github-keeps.mjs";
import { fakeGh } from "./testing/fake-gh.mjs";

const SCRIPT = fileURLToPath(new URL("./github-keeps.mjs", import.meta.url));
const REPOSITORY = "TychoHenzen/archon-home";
const HEAD = "0123456789abcdef0123456789abcdef01234567";

// The line the upkeep issue's refinement writes for the queue's comment.
const ALERTS =
  "Keeps: the `## Dependabot alerts` comment on this issue stays in place, " +
  "because the upkeep queue reads it to know alerts #1 and #13 are tracked here.";
const CODE = "Keeps: `readFiled` still returns every issue the queue filed.";
const MEASURED = "Measured: `node --test` runs in under 300 seconds.";

const ALERT = { name: "qs", ecosystem: "npm", severity: "high", summary: "a flaw", patched: "6.14.1", url: "u" };
const FILED = { key: "npm/qs/package.json", alerts: [1, 13].map((number) => ({ ...ALERT, number })) };

const bodyOf = (...lines) => `## Goal\n\nUpgrade qs.\n\n## Acceptance criteria\n\n${lines.map((line) => `- [ ] ${line}`).join("\n")}\n`;

function comment(body, extra = {}) {
  const url = "https://github.com/TychoHenzen/archon-home/issues/181#issuecomment-5001";
  return { id: 5001, html_url: url, created_at: "2026-12-17T08:00:00Z", user: { login: "pbi-bot" }, author_association: "OWNER", body, ...extra };
}

// gh as proveKeeps calls it: the issue's body, and its comments as one page.
function fakeRun(body, comments) {
  const seen = [];
  const run = (command, args) => {
    seen.push(args.join(" "));
    const stdout = args[0] === "issue" ? JSON.stringify({ body }) : JSON.stringify([comments]);
    return { status: 0, stdout, stderr: "" };
  };
  return { run, seen };
}

const prove = (body, comments) => proveKeeps(fakeRun(body, comments).run, { repository: REPOSITORY, issue: 181, head: HEAD });

test("E1: the line about the alerts comment is proved, naming the comment that was read and what it held", () => {
  const ledger = comment(filedLedger(FILED, "run-1"));
  const { lines } = prove(bodyOf(ALERTS), [comment("A passing remark."), ledger]);
  assert.equal(lines.length, 1);
  const [{ line, how, proved, evidence }] = lines;
  assert.deepEqual([line, how, proved], [ALERTS, "read-back", true]);
  assert.match(evidence, /comment 5001 \(https:\/\/github\.com\/TychoHenzen\/archon-home\/issues\/181#issuecomment-5001/u);
  assert.match(evidence, /posted 2026-12-17T08:00:00Z by pbi-bot/u);
  assert.ok(evidence.includes(`with the branch at ${HEAD}`), evidence);
  assert.ok(evidence.includes('starts "## Dependabot alerts"'), evidence);
  assert.ok(evidence.includes("`pbi-upkeep dependabot:1`"), evidence);
  assert.ok(evidence.includes("`pbi-upkeep dependabot:13`"), evidence);
  assert.ok(!evidence.includes("<!--"), "a raw marker would be hidden in the draft's body");
  assert.match(evidence, /which cover #1, #13\.$/u);
});

test("E1: run as the submit step runs it, the script prints the proof at the checkout's head", (t) => {
  const repo = initRepo(t, "keeps-");
  writeFileSync(join(repo, "a.txt"), "one\n");
  commitAll(repo);
  const head = git(repo, ["rev-parse", "HEAD"]);
  const dir = scratch(t, "keeps-gh-");
  const ledger = comment(filedLedger(FILED, "run-1"));
  const gh = fakeGh(dir, [
    ["issue view", JSON.stringify({ body: bodyOf(ALERTS) })],
    ["comments?per_page=100", JSON.stringify([[ledger]])],
  ]);
  const args = [SCRIPT, "prove", `--repository=${REPOSITORY}`, "--issue=181", `--repo=${repo}`];
  const result = spawnSync(process.execPath, args, { cwd: repo, encoding: "utf8", env: { ...process.env, ...gh.env } });
  assert.equal(result.status, 0, result.stderr);
  const out = JSON.parse(result.stdout);
  assert.deepEqual([out.issue, out.head, out.lines[0].proved], [181, head, true]);
  assert.ok(out.lines[0].evidence.includes(`with the branch at ${head}`));
});

test("Keeps: a line stays unproved, and says why, when its comment is gone", () => {
  const { lines } = prove(bodyOf(ALERTS), [comment("A passing remark.")]);
  const [{ proved, evidence, reason }] = lines;
  assert.deepEqual([proved, evidence], [false, undefined]);
  assert.match(reason, /no comment from the repository's owner or a collaborator starts with "## Dependabot alerts"/u);
});

test("Keeps: a line stays unproved when the comment no longer holds what the line says", () => {
  const only1 = comment(filedLedger({ ...FILED, alerts: [FILED.alerts[0]] }, "run-1"));
  const [{ proved, reason }] = prove(bodyOf(ALERTS), [only1]).lines;
  assert.equal(proved, false);
  assert.match(reason, /comment 5001 starts with "## Dependabot alerts" but holds nothing for #13$/u);
});

test("Keeps: a stranger's comment with the heading proves nothing, as the queue ignores it", () => {
  const stranger = comment(filedLedger(FILED, "run-1"), { author_association: "NONE" });
  const [{ proved, reason }] = prove(bodyOf(ALERTS), [stranger]).lines;
  assert.equal(proved, false);
  assert.match(reason, /no comment from the repository's owner or a collaborator/u);
});

test("Keeps: a line about what the code does is left to a passing test, never proved by a read", () => {
  const spans = "Keeps: the build stays green and the `## Dependabot alerts` comment is written by `texts.mjs`.";
  const plain = "Keeps: the upkeep queue still files one issue per package.";
  const noStay = "Keeps: the queue posts a `## Dependabot alerts` comment when it files.";
  const given = fakeRun(bodyOf(CODE, spans, plain, noStay), [comment(filedLedger(FILED, "run-1"))]);
  const { lines } = proveKeeps(given.run, { repository: REPOSITORY, issue: 181, head: HEAD });
  assert.deepEqual(lines.map(({ how }) => how), ["test", "test", "test", "test"]);
  assert.ok(lines.every((entry) => !("proved" in entry) && !("evidence" in entry)));
  assert.equal(given.seen.some((call) => call.includes("comments")), false, "no comment was read");
});

test("Keeps: Measured lines and unchecked or other lines are not this script's, so it reports only Keeps lines", () => {
  const { lines } = prove(bodyOf("E1: something a player sees.", MEASURED, ALERTS), [comment(filedLedger(FILED, "run-1"))]);
  assert.deepEqual(lines.map(({ line }) => line), [ALERTS]);
});

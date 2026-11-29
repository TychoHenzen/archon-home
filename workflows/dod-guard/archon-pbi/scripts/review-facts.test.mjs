import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { citeFlags, gitFacts, issueTexts, tryGitFacts, writeGitFacts } from "./review-facts.mjs";

// One byte past the size above which a file's lines are not counted.
const BIG = 1024 * 1024 + 1;

const git = (repo, ...args) =>
  execFileSync(
    "git",
    ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
    { cwd: repo, encoding: "utf8" },
  ).trim();

function commit(repo, message, files) {
  for (const [name, text] of Object.entries(files)) {
    if (text === null) {
      git(repo, "rm", "-q", name);
    } else {
      writeFileSync(join(repo, name), text);
      git(repo, "add", name);
    }
  }
  git(repo, "commit", "-q", "-m", message);
  return git(repo, "rev-parse", "HEAD");
}

// The shape of the issue that asked for this (archon-home#5): the PBI names an
// older commit, the branch deletes a file the PBI measured at it, and the base
// branch has moved on since the branch left it.
function repository(t) {
  const repo = mkdtempSync(join(tmpdir(), "review-facts-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  git(repo, "init", "-q", "-b", "main");
  const measured = commit(repo, "measured", { "gone.md": "a\nb\n", "kept.md": "one\n" });
  const base = commit(repo, "base", { "other.md": "x\n" });
  git(repo, "checkout", "-q", "-b", "topic");
  const head = commit(repo, "retire gone.md", {
    "gone.md": null,
    "kept.md": "one\ntwo\n",
    "new.md": "n",
    "big.bin": "\n".repeat(BIG),
  });
  git(repo, "checkout", "-q", "main");
  const tip = commit(repo, "moved on", { "later.md": "y\n" });
  git(repo, "update-ref", "refs/remotes/origin/main", tip);
  git(repo, "checkout", "-q", "topic");
  return { repo, measured, base, head, tip };
}

test("gitFacts states the commits, the changed files and their sizes at each commit", (t) => {
  const { repo, measured, base, head, tip } = repository(t);
  const texts = [`Measured at \`${measured.slice(0, 8)}\`.`, "run 5690ba43 is not a commit"];
  const lines = gitFacts({ repo, base, baseRef: "main", head, texts });
  const short = (sha) => sha.slice(0, 12);
  for (const fact of [
    `head is ${head}`,
    `the merge base is ${base}; the review's diff runs from it to head`,
    `origin/main is ${tip}`,
    "origin/main is not an ancestor of head",
    "1 commit from the merge base to head",
    `commit ${head} retire gone.md`,
    "gone.md is deleted by this pull request",
    "new.md is added by this pull request",
    "kept.md is modified by this pull request",
    `at the merge base (${short(base)}), gone.md is 4 bytes and 2 lines`,
    `at head (${short(head)}), gone.md is not a file`,
    `at head (${short(head)}), new.md is 1 byte and 0 lines`,
    `at head (${short(head)}), big.bin is ${BIG} bytes; its lines are not counted, as it is over 1 MB`,
    `PBI commit ${measured.slice(0, 8)} is ${measured}`,
    `PBI commit ${measured.slice(0, 8)} is an ancestor of head`,
    `PBI commit ${measured.slice(0, 8)} is an ancestor of the merge base`,
    `at PBI commit ${measured.slice(0, 8)} (${short(measured)}), kept.md is 4 bytes and 1 line`,
  ]) {
    assert.ok(lines.includes(fact), `missing: ${fact}`);
  }
  assert.ok(!lines.some((line) => line.includes("5690ba43")), "a hex word that is no commit is left out");
});

test("a hex word that names a tree leaves the facts and adds nothing to stderr", (t) => {
  const { repo, base, head } = repository(t);
  const tree = git(repo, "rev-parse", `${head}^{tree}`).slice(0, 8);
  const script = [
    `import { gitFacts } from ${JSON.stringify(new URL("./review-facts.mjs", import.meta.url).href)};`,
    `const lines = gitFacts(${JSON.stringify({ repo, base, baseRef: "main", head, texts: [`tree ${tree}`] })});`,
    "process.stdout.write(JSON.stringify(lines));",
  ].join("\n");
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, "");
  assert.ok(!JSON.parse(run.stdout).some((line) => line.includes(tree)), "a tree is no PBI commit");
});

test("writeGitFacts records a hash that citeFlags checks before it passes --facts", (t) => {
  const { repo, base, head } = repository(t);
  const dir = mkdtempSync(join(tmpdir(), "review-dir-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const facts = writeGitFacts({ dir, repo, base, baseRef: "main", head, texts: [] });
  writeFileSync(join(dir, "brief.json"), JSON.stringify({ root: repo, gitFacts: facts }));
  assert.deepEqual(citeFlags(dir), [`--root=${repo}`, `--facts=${facts.path}`]);
  writeFileSync(facts.path, "head is someone else\n");
  assert.throws(() => citeFlags(dir), /changed after review prep wrote it/);
});

test("tryGitFacts leaves the facts out and says why when Git cannot give them", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "review-dir-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "pbi.json"), JSON.stringify({ title: "T", body: "B" }));
  writeFileSync(join(dir, "sub-issues.json"), "[]");
  const { gitFacts: facts, note } = tryGitFacts({ dir, repo: dir, base: "0".repeat(40), baseRef: "main", head: "1".repeat(40) });
  assert.equal(facts, undefined);
  assert.match(note, /^; no Git facts \(.+\)$/);
});

test("citeFlags gives a review folder from before the facts file the checkout alone", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "review-dir-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "brief.json"), JSON.stringify({ root: "C:/checkout" }));
  assert.deepEqual(citeFlags(dir), ["--root=C:/checkout"]);
});

test("issueTexts reads the PBI and every page of its sub-issues", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "review-dir-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "pbi.json"), JSON.stringify({ title: "T", body: "B" }));
  writeFileSync(join(dir, "sub-issues.json"), JSON.stringify([[{ title: "s1", body: null }], [{ title: "s2", body: "b2" }]]));
  assert.deepEqual(issueTexts(dir), ["T", "B", "s1", "", "s2", "b2"]);
});

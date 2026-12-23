import assert from "node:assert/strict";
import { test } from "node:test";
import { gitOut } from "./cleanup-git.mjs";
import { failureSentence } from "./failures.mjs";

const KIND = ["worktree", "worktrees"];
// Trimmed from the worktree-cleanup run 4f7bfd4f of 2026-12-15.
const DNS =
  "merge check failed: Command failed: git -C C:\\repo fetch --quiet -- origin\n" +
  "fatal: unable to access 'https://github.com/o/r.git/': Could not resolve host: github.com\n (exit code 128)";

test("nothing failed gives no sentence", () => {
  assert.equal(failureSentence([], KIND), undefined);
});

test("the reason most entries share is given, on one line", () => {
  const failed = [{ branch: "c", error: "locked" }, { branch: "a", error: DNS }, { branch: "b", error: DNS }];
  assert.equal(
    failureSentence(failed, KIND),
    "2 worktrees failed: fatal: unable to access 'https://github.com/o/r.git/': " +
      "Could not resolve host: github.com (and 1 more for other reasons)",
  );
});

test("an error with no git line gives its first line, and an entry may be a plain string", () => {
  assert.equal(failureSentence([{ branch: null, error: "boom\nmore" }], KIND), "1 worktree failed: boom");
  assert.equal(failureSentence(["3 entries are gone"], ["check", "checks"]), "1 check failed: 3 entries are gone");
  assert.equal(failureSentence([{ error: "" }], KIND), "1 worktree failed: no reason given");
});

test("one git failure in many folders is one reason, not one per folder", () => {
  const noRepo = { status: 128, stdout: "", stderr: "fatal: not a git repository (or any of the parent directories): .git\n" };
  const messages = ["C:\\a", "C:\\b", "C:\\c"].map((cwd) => {
    try {
      gitOut(() => noRepo, cwd, ["worktree", "list"]);
    } catch (error) {
      return { branch: null, error: error.message };
    }
    throw new Error("gitOut did not throw");
  });
  assert.equal(
    failureSentence(messages, KIND),
    "3 worktrees failed: fatal: not a git repository (or any of the parent directories): .git",
  );
});

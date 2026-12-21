// Judges the refactorer's turn: the same test cases and every gate green, or
// the change is thrown away.
import { git } from "./build-start.mjs";
import { changedPaths } from "./checkout.mjs";
import { insideTests, oneLine, refactoredTestsVerdict } from "./tdd-checks.mjs";
import { gatesFail } from "./tdd-gates.mjs";
import { pushedAs, stagedCases, wrong } from "./tdd-verdict.mjs";

// How many smoke scenes the staged turn added (`filter` A) or removed (D).
// A renamed scene counts as one of each.
function sceneCount(repo, filter) {
  return git(repo, ["diff", "--cached", "--no-renames", "--name-only", `--diff-filter=${filter}`, "--", "Game/Smoke/"])
    .split(/\r?\n/u)
    .filter((path) => path.endsWith(".tscn")).length;
}

// Why the turn's changes to the tests lose a case or a scene, if it made any.
function testsVerdict(repo, tests, changed) {
  if (insideTests(changed, tests).length === 0) {
    return null;
  }
  git(repo, ["add", "-A"]);
  const scenes = { added: sceneCount(repo, "A"), removed: sceneCount(repo, "D") };
  return refactoredTestsVerdict({ cases: stagedCases(repo), scenes });
}

function commitRefactor({ repo, state, said }) {
  const refactoring = oneLine(said.refactoring, 50) || "tidy the code";
  const smell = oneLine(said.smell, 200);
  const body = [`Smell: ${smell || "not named"}`, String(said.summary ?? "").trim()].filter(Boolean).join("\n\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", `Refactor for #${state.issue}: ${refactoring}`, "-m", body]);
  return pushedAs(repo, state.branch, {
    verdict: { outcome: "kept", detail: `${refactoring}, for ${smell || "a smell it did not name"}` },
    failed: (message) => wrong(`the workflow could not push the refactor: ${message}`),
  });
}

// The refactorer's turn: the same test cases as before and every gate green,
// or the change is thrown away and the green code stays. Judged from the
// checkout, so a turn that declared "unchanged" but changed files is judged
// the same.
export function refactorCheck({ repo, profile, state, said, run }) {
  const changed = changedPaths(repo);
  if (changed.length === 0) {
    return { outcome: "unchanged", detail: oneLine(said.summary, 400) || "the refactorer changed nothing." };
  }
  const lost = testsVerdict(repo, profile.tests, changed);
  if (lost) {
    return lost;
  }
  const failed = gatesFail(repo, profile, run);
  return failed ? wrong(`the refactor broke a gate: ${failed}`) : commitRefactor({ repo, state, said });
}

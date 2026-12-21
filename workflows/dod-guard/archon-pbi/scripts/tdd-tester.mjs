// Judges the tester's turn: the one failing case it adds, an example it
// declares covered, or one only a rendered frame can show.
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { git, someOf } from "./build-start.mjs";
import { changedPaths } from "./checkout.mjs";
import { RED_TRAILER } from "./refs.mjs";
import { RENDER_PROFILES } from "./render.mjs";
import {
  caseVerdict,
  failingSmoke,
  frameVerdict,
  linesRemoved,
  oneLine,
  outsideTests,
  redVerdict,
  testCounts,
} from "./tdd-checks.mjs";
import { issueText } from "./tdd-files.mjs";
import { godot } from "./tdd-gates.mjs";
import { rerecordVerdict } from "./tdd-rerecord.mjs";
import { pushedAs, stagedCases, wrong } from "./tdd-verdict.mjs";

const trait = (id) => new RegExp(`Trait\\(\\s*"Example"\\s*,\\s*"${id}"\\s*\\)`, "u");

const counted = ({ output }) => ({ ...testCounts(output), output });

// Why the turn changed the wrong paths, or null when it changed test folders only.
function strayChange(changed, tests) {
  if (changed.length === 0) {
    return wrong("the tester changed nothing.");
  }
  const stray = outsideTests(changed, tests);
  return stray.length > 0 ? wrong(`the tester changed paths outside the test folders: ${someOf(stray)}.`) : null;
}

const addedScenes = (repo) =>
  git(repo, ["diff", "--cached", "--name-only", "--diff-filter=A", "--", "Game/Smoke/"])
    .split(/\r?\n/u)
    .filter((path) => path.endsWith(".tscn"))
    .map((path) => basename(path, ".tscn"));

const taggedWith = (repo, path, id) =>
  path.startsWith("UnitTests/") &&
  path.endsWith(".cs") &&
  existsSync(join(repo, path)) &&
  trait(id).test(readFileSync(join(repo, path), "utf8"));

// What the tester's turn changed, staged: the cases and smoke scenes it added,
// and why it changed any line that was there.
function stagedTest({ repo, profile, turn, said }, changed) {
  git(repo, ["add", "-A"]);
  const cases = stagedCases(repo);
  const scenes = addedScenes(repo);
  const tagged = changed.some((path) => taggedWith(repo, path, turn.id));
  const smoke = changed.some((path) => path.startsWith("Game/Smoke/"));
  const edited = linesRemoved(git(repo, ["diff", "--cached", "--numstat", "--", ...profile.tests]));
  return { cases, scenes, smoke, tagged, edited, retired: edited > 0 ? oneLine(said.retired, 900) : "" };
}

function smokeRun({ repo, profile, run }) {
  const result = run(repo, profile.smoke(godot()), profile.limit);
  return { failing: failingSmoke(result.output), output: result.output };
}

// The build, and when it passes, every test, the example's own and, where the
// turn changed a smoke scene, the smoke run.
// No formatting here: on a test that names a type the code lacks, the
// formatter's style fixes drop the using that type needs, because they cannot
// see a use for it. The green check formats once the code compiles.
function redRuns({ repo, profile, turn, run }, smokeChanged) {
  const build = run(repo, profile.compile, profile.limit);
  if (!build.ok) {
    return { build, all: null, own: null, smoke: null };
  }
  const all = counted(run(repo, profile.unit, profile.limit));
  const own = counted(run(repo, profile.unitOf(turn.id), profile.limit));
  return { build, all, own, smoke: smokeChanged ? smokeRun({ repo, profile, run }) : null };
}

// The reason for the old cases the turn rewrote or removed goes in the commit,
// where the pull request's reviewer reads it, and in the verdict, which the
// implementer's brief quotes.
function commitRed({ repo, state, turn }, verdict, { retired, words }) {
  const message = [
    "-m",
    `Test ${turn.id}: ${turn.name} (#${state.issue})`,
    ...(retired ? ["-m", `Retired: ${retired}`] : []),
    "-m",
    `${RED_TRAILER}: ${turn.id}`,
  ];
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", ...message]);
  const also = `\nThe tester also rewrote or removed existing tests: ${retired}`;
  const detail = retired ? `${verdict.detail}${also}` : verdict.detail;
  return { ...verdict, detail, sha: git(repo, ["rev-parse", "HEAD"]), rerecord: words };
}

// The tester's case turn: only the test folders changed, at most one case
// more than before, a reason for every existing test line the turn changed,
// and only cases the turn wrote fail. Words the tester names in `rerecord`
// must be the issue's own. A red test is committed, never pushed: it goes
// out with the change that makes it pass. Its `Red` trailer keeps settle from
// publishing it to the issue branch if the stage stops first (publish.mjs).
export function redCheck(args) {
  const { dir, repo, profile, state, turn, said } = args;
  const changed = changedPaths(repo);
  const stray = strayChange(changed, profile.tests);
  if (stray) {
    return stray;
  }
  const written = stagedTest(args, changed);
  const shape = caseVerdict({ ...written, id: turn.id });
  if (shape) {
    return shape;
  }
  const rerecord = rerecordVerdict({ body: issueText(dir), words: said.rerecord, issue: state.issue });
  if (rerecord.wrong) {
    return rerecord.wrong;
  }
  const verdict = redVerdict({ scene: written.scenes[0] ?? "", ...redRuns(args, written.smoke), id: turn.id });
  const reason = { retired: written.retired, words: rerecord.words };
  return verdict.outcome === "red" ? commitRed(args, verdict, reason) : verdict;
}

// The tester's covered turn: nothing changed, and at least one case of the
// example passes. The empty commit's `Example: <id>` trailer is how a later
// run knows the example is done.
export function coveredCheck({ repo, state, turn }) {
  const changed = changedPaths(repo);
  if (changed.length > 0) {
    return wrong(`the tester declared ${turn.id} covered but changed files: ${someOf(changed)}.`);
  }
  const example = state.examples.find(({ id }) => id === turn.id);
  if (example.cycles === 0) {
    return wrong(`no test case of ${turn.id} passes yet, so it cannot be covered.`);
  }
  const subject = `Cover ${turn.id}: ${turn.name} (#${state.issue})`;
  git(repo, ["commit", "-q", "--allow-empty", "-m", subject, "-m", `Example: ${turn.id}`]);
  return pushedAs(repo, state.branch, {
    verdict: { outcome: "covered", detail: `${example.cycles} passing case(s) pin ${turn.id}` },
    failed: (message) => ({
      outcome: "blocked",
      detail: `the workflow could not push the commit that closes ${turn.id}: ${message}`,
    }),
  });
}

// The tester's frame turn: nothing changed, and the repository has a render
// check to show the example. The implementer's next turn builds it.
export function frameCheck({ dir, repo, repository, state, turn, said }) {
  const rendered = Object.hasOwn(RENDER_PROFILES, repository);
  const changed = changedPaths(repo);
  const verdict = frameVerdict({ changed, rendered, id: turn.id, repository, summary: said.summary });
  if (verdict.outcome !== "frame") {
    return verdict;
  }
  const rerecord = rerecordVerdict({ body: issueText(dir), words: said.rerecord, issue: state.issue });
  return rerecord.wrong ?? { ...verdict, rerecord: rerecord.words };
}

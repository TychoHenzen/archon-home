// The script nodes of the spec path's build (tdd.mjs says what it is). Each
// command runs git, gh, dotnet or Godot in the run's checkout, hands the
// results to tdd.mjs, tdd-checks.mjs, tdd-record.mjs and tdd-rerecord.mjs to
// judge, and prints JSON for its node's output_format.
//
// Every check leaves the checkout clean: a turn that passes is committed, and
// one that fails is thrown away. Settle would otherwise commit and push the
// leftovers as unfinished work, untested.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { discardSubmodules } from "../../archon-shared/scripts/submodules.mjs";
import { git, issueNumber, pushed, readIssue, someOf, takeIssue } from "./build-start.mjs";
import { postComment, runProcess } from "./discoveries.mjs";
import { changedPaths } from "./pbi.mjs";
import { RED_TRAILER } from "./refs.mjs";
import { RENDER_PROFILES } from "./render.mjs";
import { examplesFrom } from "./spec.mjs";
import {
  abandoned,
  begin,
  briefFor,
  closeCapped,
  cycleCounts,
  doneIds,
  newState,
  nextTurn,
  PROFILES,
  ROLE_NAMES,
  recordTurn,
} from "./tdd.mjs";
import {
  caseCount,
  caseVerdict,
  failingSmoke,
  frameVerdict,
  insideTests,
  linesRemoved,
  oneLine,
  outsideTests,
  redVerdict,
  refactoredTestsVerdict,
  tail,
  testCounts,
} from "./tdd-checks.mjs";
import { exec, gatesFail, godot } from "./tdd-gates.mjs";
import {
  pathsOutside,
  pathsUnder,
  recordedNote,
  recordedVerdict,
} from "./tdd-record.mjs";
import { rerecordVerdict } from "./tdd-rerecord.mjs";

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const statePath = (dir) => join(dir, "state.json");
// The issue's text, which start keeps, so the tester's turn can check that
// the words it names are the issue's own.
const issuePath = (dir) => join(dir, "issue.md");
const issueText = (dir) => (existsSync(issuePath(dir)) ? readFileSync(issuePath(dir), "utf8") : "");

function profileOf(repository) {
  const profile = Object.hasOwn(PROFILES, repository) ? PROFILES[repository] : null;
  if (!profile) {
    throw new Error(`${repository} has no test-first profile in tdd.mjs`);
  }
  return profile;
}

// Drops whatever the turn left in the working tree. `to` is the commit to go
// back to: the turn's base keeps the work before it, origin/<branch> also
// drops a red test that never went green.
function discard(repo, to) {
  git(repo, ["reset", "-q", "--hard", to]);
  git(repo, ["clean", "-fdq"]);
  discardSubmodules(repo);
}

// The writes closeCapped makes for an example the cycle limit closed: an
// empty commit whose `Example` trailer marks it done, as coveredCheck's does,
// the push, and the note on the issue.
function capWriter(repo, dir) {
  return {
    commit: ([subject, body]) => git(repo, ["commit", "-q", "--allow-empty", "-m", subject, "-m", body]),
    push: (branch) => pushed(repo, branch),
    reset: (branch) => discard(repo, `origin/${branch}`),
    note: ({ repository, issue, body }) => postComment(runProcess, { repository, issue, body, scratch: dir }),
  };
}

const stopped = (blocked, unblocksWhen) =>
  JSON.stringify({ outcome: "blocked", branch: "", left: 0, blocked, unblocks_when: unblocksWhen, summary: blocked });

// next-ticket's start, for a spec: the branch (new, or the one a stopped run
// pushed), the assignee, In Progress, and the examples still to do.
function startCommand({ repository, issue, dir, repo }) {
  const number = issueNumber(issue);
  if (!Object.hasOwn(PROFILES, repository)) {
    return stopped(
      `${repository} has no test-first profile in tdd.mjs, so #${number}'s spec cannot be built there.`,
      "Someone adds the repository's test commands to PROFILES in tdd.mjs. Until then the route gives the repository's specs the plain build.",
    );
  }
  try {
    const { read, stop } = readIssue(repo, { repository, number, build: "build" });
    if (stop) {
      return stopped(...stop);
    }
    const examples = examplesFrom(read.body);
    const { branch, base } = takeIssue(repo, { repository, number, title: read.title });
    const range = `origin/${base}..HEAD`;
    const done = doneIds(git(repo, ["log", "--format=%(trailers:key=Example,valueonly)", range]));
    const cycles = cycleCounts(git(repo, ["log", "--format=%(trailers:key=Cycle,valueonly)", range]));
    mkdirSync(join(dir, "turns"), { recursive: true });
    const state = closeCapped(newState({ issue: number, repository, branch, base, examples, done, cycles }), capWriter(repo, dir));
    writeJson(statePath(dir), state);
    for (const { id, text } of examples) {
      writeFileSync(join(dir, `${id}.md`), `${text}\n`);
    }
    writeFileSync(issuePath(dir), `${read.body}\n`);
    const left = state.examples.filter(({ done: closed }) => !closed).length;
    const summary = `${branch}: ${left} of ${examples.length} examples left to build`;
    return JSON.stringify({ outcome: "ready", branch, left, blocked: "", unblocks_when: "", summary });
  } catch (error) {
    return stopped(
      `The spec build could not start on #${number}: ${error.message}`,
      "Someone fixes what the message names, then the queue starts the build again.",
    );
  }
}

// The state with any turn that never reached its verdict counted as a failed
// try, and the checkout cleared of what it left.
function settled(dir, repo) {
  const state = readJson(statePath(dir));
  if (!state.pending) {
    return state;
  }
  const crashed = abandoned(state);
  discard(repo, nextTurn(crashed).state === "blocked" ? `origin/${state.branch}` : state.pending.base);
  const after = closeCapped(crashed, capWriter(repo, dir));
  writeJson(statePath(dir), after);
  return after;
}

// The next turn, and its brief in a file of its own, so the role's session
// reads this turn's brief and never one it read before.
export function nextCommand({ dir, repo }) {
  const state = settled(dir, repo);
  const next = nextTurn(state);
  let brief = "";
  if (next.state === "run") {
    const head = git(repo, ["rev-parse", "HEAD"]);
    brief = join(dir, "turns", `${String(state.log.length + 1).padStart(3, "0")}-${ROLE_NAMES[next.role]}.md`);
    writeFileSync(brief, briefFor(state, { file: join(dir, `${next.id}.md`), head }));
    writeJson(statePath(dir), begin(state, { base: head }));
  }
  return JSON.stringify({ role: "", id: "", name: "", blocked: "", ...next, brief });
}

const wrong = (detail) => ({ outcome: "wrong", detail });
const trait = (id) => new RegExp(`Trait\\(\\s*"Example"\\s*,\\s*"${id}"\\s*\\)`, "u");

// A test run's result with its counts read from the output. `run` is the
// check's command runner (exec, unless a test replaced it).
function counted(run, repo, command, limit) {
  const result = run(repo, command, limit);
  return { ...testCounts(result.output), output: result.output, ranOut: result.ranOut };
}

// The tester's case turn: only the test folders changed, at most one case
// more than before, a reason for every existing test line the turn changed,
// and only cases the turn wrote fail. Words the tester names in `rerecord`
// must be the issue's own. A red test is committed, never pushed: it goes
// out with the change that makes it pass. Its `Red` trailer keeps settle from
// publishing it to the issue branch if the stage stops first (publish.mjs).
function redCheck({ dir, repo, profile, state, turn, said, run }) {
  const changed = changedPaths(repo);
  if (changed.length === 0) {
    return wrong("the tester changed nothing.");
  }
  const stray = outsideTests(changed, profile.tests);
  if (stray.length > 0) {
    return wrong(`the tester changed paths outside the test folders: ${someOf(stray)}.`);
  }
  git(repo, ["add", "-A"]);
  const cases = caseCount(git(repo, ["diff", "--cached", "-U0", "--", "UnitTests/"]));
  const scenes = git(repo, ["diff", "--cached", "--name-only", "--diff-filter=A", "--", "Game/Smoke/"])
    .split(/\r?\n/u)
    .filter((path) => path.endsWith(".tscn"))
    .map((path) => basename(path, ".tscn"));
  const tagged = changed.some(
    (path) => path.startsWith("UnitTests/") && path.endsWith(".cs") && existsSync(join(repo, path)) && trait(turn.id).test(readFileSync(join(repo, path), "utf8")),
  );
  const smokeChanged = changed.some((path) => path.startsWith("Game/Smoke/"));
  const edited = linesRemoved(git(repo, ["diff", "--cached", "--numstat", "--", ...profile.tests]));
  const retired = edited > 0 ? oneLine(said.retired, 900) : "";
  const shape = caseVerdict({ cases, scenes, smoke: smokeChanged, tagged, edited, retired, id: turn.id });
  if (shape) {
    return shape;
  }
  const rerecord = rerecordVerdict({ body: issueText(dir), words: said.rerecord, issue: state.issue });
  if (rerecord.wrong) {
    return rerecord.wrong;
  }
  // No formatting here: on a test that names a type the code lacks, the
  // formatter's style fixes drop the using that type needs, because they
  // cannot see a use for it. The green check formats once the code compiles.
  // A command that outlives the profile's limit is stopped, and the turn is
  // wrong with that command's last output, as a gate's hang is.
  const build = run(repo, profile.compile, profile.limit);
  if (build.ranOut) {
    return wrong(build.ranOut);
  }
  const scene = scenes[0] ?? "";
  let all = null;
  let own = null;
  let smoke = null;
  if (build.ok) {
    all = counted(run, repo, profile.unit, profile.limit);
    if (all.ranOut) {
      return wrong(all.ranOut);
    }
    own = counted(run, repo, profile.unitOf(turn.id), profile.limit);
    if (own.ranOut) {
      return wrong(own.ranOut);
    }
    if (smokeChanged) {
      const result = run(repo, profile.smoke(godot()), profile.limit);
      if (result.ranOut) {
        return wrong(result.ranOut);
      }
      smoke = { failing: failingSmoke(result.output), output: result.output };
    }
  }
  const verdict = redVerdict({ scene, build, all, own, smoke, id: turn.id });
  if (verdict.outcome !== "red") {
    return verdict;
  }
  // The reason for the old cases the turn rewrote or removed goes in the
  // commit, where the pull request's reviewer reads it, and in the verdict,
  // which the implementer's brief quotes.
  const message = [
    "-m",
    `Test ${turn.id}: ${turn.name} (#${state.issue})`,
    ...(retired ? ["-m", `Retired: ${retired}`] : []),
    "-m",
    `${RED_TRAILER}: ${turn.id}`,
  ];
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", ...message]);
  const detail = retired ? `${verdict.detail}\nThe tester also rewrote or removed existing tests: ${retired}` : verdict.detail;
  return { ...verdict, detail, sha: git(repo, ["rev-parse", "HEAD"]), rerecord: rerecord.words };
}

// The tester's covered turn: nothing changed, and at least one case of the
// example passes. The empty commit's `Example: <id>` trailer is how a later
// run knows the example is done.
function coveredCheck({ repo, state, turn }) {
  const changed = changedPaths(repo);
  if (changed.length > 0) {
    return wrong(`the tester declared ${turn.id} covered but changed files: ${someOf(changed)}.`);
  }
  const example = state.examples.find(({ id }) => id === turn.id);
  if (example.cycles === 0) {
    return wrong(`no test case of ${turn.id} passes yet, so it cannot be covered.`);
  }
  git(repo, ["commit", "-q", "--allow-empty", "-m", `Cover ${turn.id}: ${turn.name} (#${state.issue})`, "-m", `Example: ${turn.id}`]);
  try {
    const head = pushed(repo, state.branch);
    return { outcome: "covered", detail: `${example.cycles} passing case(s) pin ${turn.id}`, sha: head };
  } catch (error) {
    return { outcome: "blocked", detail: `the workflow could not push the commit that closes ${turn.id}: ${error.message}` };
  }
}

// The tester's frame turn: nothing changed, and the repository has a render
// check to show the example. The implementer's next turn builds it.
function frameCheck({ dir, repo, repository, state, turn, said }) {
  const rendered = Object.hasOwn(RENDER_PROFILES, repository);
  const verdict = frameVerdict({ changed: changedPaths(repo), rendered, id: turn.id, repository, summary: said.summary });
  if (verdict.outcome !== "frame") {
    return verdict;
  }
  const rerecord = rerecordVerdict({ body: issueText(dir), words: said.rerecord, issue: state.issue });
  return rerecord.wrong ?? { ...verdict, rerecord: rerecord.words };
}

// The gates failed on the implementer's change. A change can rightly alter
// what a saved expected-output file holds, and no session may write one, so
// the build records the saved files again from the new code (the profile's
// `record`). What that changes stays only when the tester named words of the
// issue that call for it, and only once every gate passes again with it
// (owner, 2026-12-11, archon-home #90). Returns { failed }, why the turn
// still fails, or { recorded, note } for the commit. A record that changed
// no saved file leaves the gate's failure as it was. A record that failed
// is news only when the tester named words, so the build meant to keep it.
// The record command runs through `run` under the profile's limit, as every
// command of a check does, and one that runs out of time is always news: its
// code is the implementer's, so the try is told it hung.
function recordAgain({ repo, profile, state, turn, failed, run }) {
  if (!profile.record || !profile.saved) {
    return { failed };
  }
  const words = state.examples.find(({ id }) => id === turn.id).rerecord ?? "";
  // Read after the gates, which format first and so may rewrite files the
  // implementer never touched: only what the record itself changes is its.
  const before = new Set(changedPaths(repo));
  const result = run(repo, profile.record, profile.limit);
  if (result.ranOut) {
    return { failed: `${failed}\n${result.ranOut}` };
  }
  if (!result.ok) {
    const [program, args] = profile.record;
    const why = `The build could not record the saved files again from the new code, because ${program} ${args.join(" ")} failed: ${tail(result.output, 600)}`;
    return { failed: words ? `${failed}\n${why}` : failed };
  }
  const fresh = changedPaths(repo).filter((path) => !before.has(path));
  const recorded = pathsUnder(fresh, profile.saved);
  if (recorded.length === 0) {
    return { failed };
  }
  const refused = recordedVerdict({ recorded, stray: pathsOutside(fresh, profile.saved), words, issue: state.issue, failed });
  if (refused) {
    return { failed: refused.detail };
  }
  const again = gatesFail(repo, profile, run);
  if (again) {
    return { failed: `with ${recorded.join(", ")} recorded again from the new code, ${again}` };
  }
  return { recorded, note: recordedNote({ recorded, words, issue: state.issue }) };
}

// The implementer's turn: the tests and the saved files untouched, every gate
// green, with the saved files recorded again from the new code where the
// issue calls for that. Then the change is committed with `message`
// ([subject, body]) and pushed, and the turn ends in `verdict`. A commit that
// carries recorded files opens its body with their names and the issue's
// words that call for the change.
function implemented({ repo, profile, state, turn, run }, message, verdict) {
  const changed = changedPaths(repo);
  if (changed.length === 0) {
    return wrong("the implementer changed nothing.");
  }
  const touched = insideTests(changed, profile.tests);
  if (touched.length > 0) {
    return wrong(
      `the implementer changed the tests, which only the tester may do: ${someOf(touched)}. When the issue makes an existing test wrong, hand the case back and name that test, and the tester rewrites or removes it. ` +
        "Leave a saved expected-output file alone too: when the issue calls for what it holds to change, the build records it again from your code.",
    );
  }
  // ASSUMPTION: a gate that ran out of time is a hang, not a failure the
  // saved files could explain, so the turn is wrong at once and the record
  // command never runs after it (the E2 hang test in tdd-cli.test.mjs says
  // the gates after a hung one do not run).
  let hung = false;
  const watched = (...args) => {
    const result = run(...args);
    hung ||= Boolean(result.ranOut);
    return result;
  };
  const failed = gatesFail(repo, profile, watched);
  const record = failed ? (hung ? { failed } : recordAgain({ repo, profile, state, turn, failed, run })) : {};
  if (record.failed) {
    return wrong(record.failed);
  }
  const body = record.note ? `${record.note}\n\n${message[1]}` : message[1];
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", message[0], "-m", body]);
  const detail = record.note ? `${verdict.detail}, with ${record.recorded.join(", ")} recorded again from the new code` : verdict.detail;
  // ASSUMPTION: a run that dies between this push and the state write leaves
  // origin ahead of the turn's base; the next start reads the trailer back
  // from origin and goes on from there.
  try {
    const head = pushed(repo, state.branch);
    return { ...verdict, detail, sha: head };
  } catch (error) {
    return { outcome: "blocked", detail: `the workflow could not push the ${verdict.outcome} commit: ${error.message}` };
  }
}

// A green commit carries `Cycle: <id>`, so a later run counts the example's passing cases.
function greenCheck(args) {
  const { state, turn } = args;
  const example = state.examples.find(({ id }) => id === turn.id);
  const subject = `Pass ${turn.id} case ${example.cycles + 1}: ${turn.name} (#${state.issue})`;
  return implemented(args, [subject, `Cycle: ${turn.id}`], { outcome: "green", detail: "the case passes with every gate green" });
}

// A frame turn's commit carries `Example: <id>`, which closes the example as
// a covered example's commit does. No test pins what it built, so its
// evidence is the render check's frames, and submit reads the subject to
// tell the two apart.
function builtCheck(args) {
  const { state, turn } = args;
  const subject = `Build ${turn.id} for the render check: ${turn.name} (#${state.issue})`;
  const body = `No test can show ${turn.id}, so the render check's frames of the game are its evidence.\n\nExample: ${turn.id}`;
  return implemented(args, [subject, body], { outcome: "built", detail: `${turn.id} is built with every gate green, for the render check to show` });
}

// How many smoke scenes the staged turn added (`filter` A) or removed (D).
// A renamed scene counts as one of each.
function sceneCount(repo, filter) {
  return git(repo, ["diff", "--cached", "--no-renames", "--name-only", `--diff-filter=${filter}`, "--", "Game/Smoke/"])
    .split(/\r?\n/u)
    .filter((path) => path.endsWith(".tscn")).length;
}

// The refactorer's turn: the same test cases as before and every gate green,
// or the change is thrown away and the green code stays. Judged from the
// checkout, so a turn that declared "unchanged" but changed files is judged
// the same.
function refactorCheck({ repo, profile, state, said, run }) {
  const changed = changedPaths(repo);
  if (changed.length === 0) {
    return { outcome: "unchanged", detail: oneLine(said.summary, 400) || "the refactorer changed nothing." };
  }
  if (insideTests(changed, profile.tests).length > 0) {
    git(repo, ["add", "-A"]);
    const cases = caseCount(git(repo, ["diff", "--cached", "-U0", "--", "UnitTests/"]));
    const kept = refactoredTestsVerdict({ cases, scenes: { added: sceneCount(repo, "A"), removed: sceneCount(repo, "D") } });
    if (kept) {
      return kept;
    }
  }
  const failed = gatesFail(repo, profile, run);
  if (failed) {
    return wrong(`the refactor broke a gate: ${failed}`);
  }
  const refactoring = oneLine(said.refactoring, 50) || "tidy the code";
  const body = [`Smell: ${oneLine(said.smell, 200) || "not named"}`, String(said.summary ?? "").trim()].filter(Boolean).join("\n\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", `Refactor for #${state.issue}: ${refactoring}`, "-m", body]);
  try {
    const head = pushed(repo, state.branch);
    return { outcome: "kept", detail: `${refactoring}, for ${oneLine(said.smell, 200) || "a smell it did not name"}`, sha: head };
  } catch (error) {
    return wrong(`the workflow could not push the refactor: ${error.message}`);
  }
}

// A session's declaration, or a stand-in when it ended without one: the
// checkout is judged the same either way.
function declared(result) {
  try {
    const parsed = JSON.parse(result);
    if (parsed && typeof parsed.outcome === "string") {
      return parsed;
    }
  } catch {
    // An empty or broken declaration falls through to the stand-in.
  }
  return { outcome: "done", summary: "the session ended without declaring a result" };
}

function verdictOf({ dir, repo, repository, profile, state, turn, said, run }) {
  const args = { dir, repo, repository, profile, state, turn, said, run };
  if (turn.role === "refactor") {
    return refactorCheck(args);
  }
  if (said.outcome === "blocked") {
    return { outcome: "blocked", detail: oneLine(said.summary, 900) };
  }
  if (turn.role === "implement") {
    if (said.outcome === "handback") {
      return { outcome: "handback", detail: oneLine(said.summary, 900) };
    }
    return state.turn.frame ? builtCheck(args) : greenCheck(args);
  }
  if (said.outcome === "covered") {
    return coveredCheck(args);
  }
  return said.outcome === "frame" ? frameCheck(args) : redCheck(args);
}

// Judges the turn the state has pending against `profile`, the
// repository's test-first commands, and returns the verdict. `run` runs each
// command of the profile (exec, which stops a command at its limit). A test
// replaces it to say how each command ends without running it.
export function checkTurn({ dir, repo, repository, profile, result, run = exec }) {
  const state = readJson(statePath(dir));
  const turn = nextTurn(state);
  if (turn.state !== "run" || state.pending?.role !== turn.role || state.pending?.id !== turn.id) {
    throw new Error(`no ${turn.id ?? ""} turn is waiting for its check: the examples are ${turn.state}`);
  }
  // A commit the session made, though its rules forbid one, becomes a change
  // in the tree again, so the checks below see all of its work.
  git(repo, ["reset", "-q", state.pending.base]);
  const verdict = verdictOf({ dir, repo, repository, profile, state, turn, said: declared(result), run });
  if (["wrong", "blocked", "handback"].includes(verdict.outcome)) {
    discard(repo, state.pending.base);
  }
  // A refactor turn that ends the example's last cycle closes it here, on
  // the pushed head the turn left.
  const recorded = closeCapped(recordTurn(state, verdict), capWriter(repo, dir));
  writeJson(statePath(dir), recorded);
  if (verdict.outcome === "handback" || nextTurn(recorded).state === "blocked") {
    discard(repo, `origin/${state.branch}`);
  }
  return { id: turn.id, role: turn.role, outcome: verdict.outcome, detail: verdict.detail };
}

// The check node's command: the verdict of checkTurn against the repository's
// profile, as JSON.
export function checkCommand({ dir, repo, repository, result, run = exec }) {
  return JSON.stringify(checkTurn({ dir, repo, repository, profile: profileOf(repository), result, run }));
}

// The example loop's until_bash: exit 0 once no turn is left to run.
function leftCommand({ dir }) {
  return { out: "", code: nextTurn(readJson(statePath(dir))).state === "run" ? 1 : 0 };
}

// Runs after the loop however it ended, so a last turn that crashed is
// counted and its leftovers cleared here. Turns still left mean the loop
// stopped early (Archon failed an iteration, or max_iterations ran out).
// It always prints a state, since the step reads it on every spec build.
function statusCommand({ dir, repo }) {
  if (!existsSync(statePath(dir))) {
    return JSON.stringify({ state: "blocked", blocked: "The spec build never started; the start step says why." });
  }
  const next = nextTurn(settled(dir, repo));
  if (next.state === "run") {
    return JSON.stringify({
      state: "blocked",
      blocked: `The example loop stopped with the ${ROLE_NAMES[next.role]}'s turn on ${next.id} still to run; the run's log says why.`,
    });
  }
  return JSON.stringify({ state: next.state, blocked: next.blocked ?? "" });
}

// Checks every example is closed, the checkout is clean and origin holds its
// head. Like status, it always prints a result for the step to read.
function finishCommand({ dir, repo }) {
  const print = (outcome, blocked, unblocksWhen, summary = blocked) =>
    JSON.stringify({ outcome, blocked, unblocks_when: unblocksWhen, summary });
  if (!existsSync(statePath(dir))) {
    return print("blocked", "The spec build never started.", "The start step's message says what to fix.");
  }
  const state = readJson(statePath(dir));
  const next = nextTurn(state);
  if (next.state !== "done") {
    return print("blocked", next.blocked || `#${state.issue}'s examples are not all built.`, "The example loop's verdicts say what to fix.");
  }
  try {
    const dirty = changedPaths(repo);
    if (dirty.length > 0) {
      discard(repo, `origin/${state.branch}`);
      return print("blocked", `#${state.issue}'s build left uncommitted paths: ${someOf(dirty)}.`, "Someone reads the run's log.");
    }
    const head = pushed(repo, state.branch);
    return print("ready", "", "", `${state.branch} is pushed at ${head.slice(0, 8)} with every example covered.`);
  } catch (error) {
    discard(repo, `origin/${state.branch}`);
    return print(
      "blocked",
      `#${state.issue}'s build could not finish: ${error.message}`,
      "Someone fixes what the message names, then the queue runs the build again.",
    );
  }
}

runCli({
  url: import.meta.url,
  name: "tdd-cli.mjs",
  commands: {
    start: startCommand,
    next: nextCommand,
    check: checkCommand,
    left: leftCommand,
    status: statusCommand,
    finish: finishCommand,
  },
});

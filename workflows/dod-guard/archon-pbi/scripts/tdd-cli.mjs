// The script nodes of the spec path's build (tdd.mjs says what it is). Each
// command runs git, gh, dotnet or Godot in the run's checkout, hands the
// results to tdd.mjs and tdd-checks.mjs to judge, and prints JSON for its
// node's output_format.
//
// Every check leaves the checkout clean: a turn that passes is committed, and
// one that fails is thrown away. Settle would otherwise commit and push the
// leftovers as unfinished work, untested.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import process from "node:process";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { discardSubmodules } from "../../archon-shared/scripts/submodules.mjs";
import { git, issueNumber, pushed, readIssue, someOf, takeIssue } from "./build-start.mjs";
import { postComment, runProcess } from "./discoveries.mjs";
import { changedPaths } from "./pbi.mjs";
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

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const statePath = (dir) => join(dir, "state.json");

// One profile command, `[program, args]`, judged by its exit code alone.
function exec(repo, [program, args]) {
  const command = program === "node" ? process.execPath : program;
  const result = spawnSync(command, args, { cwd: repo, encoding: "utf8", windowsHide: true, maxBuffer: 1 << 26 });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}${result.error ? result.error.message : ""}`;
  return { ok: result.status === 0, output };
}

const godot = () => process.env.GODOT || undefined;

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
function nextCommand({ dir, repo }) {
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

function run(repo, command) {
  const result = exec(repo, command);
  return { ...testCounts(result.output), output: result.output };
}

// The tester's case turn: only the test folders changed, at most one case
// more than before, a reason for every existing test line the turn changed,
// and only cases the turn wrote fail. A red test is committed, never
// pushed: it goes out with the change that makes it pass.
function redCheck({ repo, profile, state, turn, said }) {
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
  // No formatting here: on a test that names a type the code lacks, the
  // formatter's style fixes drop the using that type needs, because they
  // cannot see a use for it. The green check formats once the code compiles.
  const build = exec(repo, profile.compile);
  const scene = scenes[0] ?? "";
  let all = null;
  let own = null;
  let smoke = null;
  if (build.ok) {
    all = run(repo, profile.unit);
    own = run(repo, profile.unitOf(turn.id));
    if (smokeChanged) {
      const result = exec(repo, profile.smoke(godot()));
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
  const message = ["-m", `Test ${turn.id}: ${turn.name} (#${state.issue})`, ...(retired ? ["-m", `Retired: ${retired}`] : [])];
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", ...message]);
  const detail = retired ? `${verdict.detail}\nThe tester also rewrote or removed existing tests: ${retired}` : verdict.detail;
  return { ...verdict, detail, sha: git(repo, ["rev-parse", "HEAD"]) };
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

// Formats, then runs CI's required jobs in order. Returns the first failure, or "".
function gatesFail(repo, profile) {
  for (const command of [profile.format, ...profile.gates(godot())]) {
    const result = exec(repo, command);
    if (!result.ok) {
      return `${command[0]} ${command[1].slice(0, 2).join(" ")} failed: ${tail(result.output)}`;
    }
  }
  return "";
}

// The tester's frame turn: nothing changed, and the repository has a render
// check to show the example. The implementer's next turn builds it.
function frameCheck({ repo, repository, turn, said }) {
  const rendered = Object.hasOwn(RENDER_PROFILES, repository);
  return frameVerdict({ changed: changedPaths(repo), rendered, id: turn.id, repository, summary: said.summary });
}

// The implementer's turn: the tests untouched, every gate green. Then the
// change is committed with `message` ([subject, body]) and pushed, and the
// turn ends in `verdict`.
function implemented({ repo, profile, state }, message, verdict) {
  const changed = changedPaths(repo);
  if (changed.length === 0) {
    return wrong("the implementer changed nothing.");
  }
  const touched = insideTests(changed, profile.tests);
  if (touched.length > 0) {
    return wrong(
      `the implementer changed the tests, which only the tester may do: ${someOf(touched)}. When the issue makes an existing test wrong, hand the case back and name that test, and the tester rewrites or removes it.`,
    );
  }
  const failed = gatesFail(repo, profile);
  if (failed) {
    return wrong(failed);
  }
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", message[0], "-m", message[1]]);
  // ASSUMPTION: a run that dies between this push and the state write leaves
  // origin ahead of the turn's base; the next start reads the trailer back
  // from origin and goes on from there.
  try {
    const head = pushed(repo, state.branch);
    return { ...verdict, sha: head };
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
function refactorCheck({ repo, profile, state, said }) {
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
  const failed = gatesFail(repo, profile);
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

function verdictOf({ repo, repository, profile, state, turn, said }) {
  const args = { repo, repository, profile, state, turn, said };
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

function checkCommand({ dir, repo, repository, result }) {
  const state = readJson(statePath(dir));
  const turn = nextTurn(state);
  if (turn.state !== "run" || state.pending?.role !== turn.role || state.pending?.id !== turn.id) {
    throw new Error(`no ${turn.id ?? ""} turn is waiting for its check: the examples are ${turn.state}`);
  }
  const profile = profileOf(repository);
  // A commit the session made, though its rules forbid one, becomes a change
  // in the tree again, so the checks below see all of its work.
  git(repo, ["reset", "-q", state.pending.base]);
  const verdict = verdictOf({ repo, repository, profile, state, turn, said: declared(result) });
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
  return JSON.stringify({ id: turn.id, role: turn.role, outcome: verdict.outcome, detail: verdict.detail });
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

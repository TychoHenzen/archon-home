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
import { ghJson, inStatus, linkedProject, replyLine } from "../../archon-shared/scripts/backlog.mjs";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { discardSubmodules, syncSubmodules } from "../../archon-shared/scripts/submodules.mjs";
import { runProcess } from "./discoveries.mjs";
import { changedPaths } from "./pbi.mjs";
import {
  abandoned,
  begin,
  branchName,
  briefFor,
  cycleCounts,
  doneIds,
  examplesFrom,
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
  insideTests,
  oneLine,
  outsideTests,
  redVerdict,
  tail,
  testCounts,
} from "./tdd-checks.mjs";

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const statePath = (dir) => join(dir, "state.json");

function git(repo, args) {
  const result = spawnSync("git", args, { cwd: repo, encoding: "utf8", windowsHide: true });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${(result.stderr || result.stdout).trim()}`);
  }
  return result.stdout.trim();
}

// One profile command, `[program, args]`, judged by its exit code alone.
function exec(repo, [program, args]) {
  const command = program === "node" ? process.execPath : program;
  const result = spawnSync(command, args, { cwd: repo, encoding: "utf8", windowsHide: true, maxBuffer: 1 << 26 });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}${result.error ? result.error.message : ""}`;
  return { ok: result.status === 0, output };
}

const godot = () => process.env.GODOT || undefined;

function someOf(paths, count = 5) {
  const listed = paths.slice(0, count).join(", ");
  return paths.length > count ? `${listed} and ${paths.length - count} more` : listed;
}

function issueNumber(value) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    throw new Error(`--issue must be an issue number, not ${value}`);
  }
  return number;
}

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

function pushed(repo, branch) {
  git(repo, ["push", "-q", "origin", `HEAD:refs/heads/${branch}`]);
  const remote = git(repo, ["ls-remote", "--heads", "origin", branch]).split(/\s+/u)[0] ?? "";
  const head = git(repo, ["rev-parse", "HEAD"]);
  if (remote !== head) {
    throw new Error(`origin/${branch} is at ${remote.slice(0, 8) || "nothing"} after the push, not ${head.slice(0, 8)}`);
  }
  return head;
}

const stopped = (blocked, unblocksWhen) =>
  JSON.stringify({ outcome: "blocked", branch: "", left: 0, blocked, unblocks_when: unblocksWhen, summary: blocked });

function branchFor(repo, { repository, number, title }) {
  git(repo, ["fetch", "-q", "origin"]);
  const heads = git(repo, ["ls-remote", "--heads", "origin", `codex/${number}-*`])
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => line.split("\t")[1].replace("refs/heads/", ""));
  if (heads.length > 1) {
    throw new Error(`#${number} has several branches on origin: ${heads.join(", ")}`);
  }
  const base = ghJson(runProcess, ["repo", "view", repository, "--json", "defaultBranchRef"], "the default branch")
    .defaultBranchRef.name;
  if (heads.length === 1) {
    // -C drops local commits a stopped run never pushed: only green work is pushed.
    git(repo, ["switch", "-q", "-C", heads[0], `origin/${heads[0]}`]);
    syncSubmodules(repo);
    return { branch: heads[0], base };
  }
  const branch = branchName(number, title);
  git(repo, ["switch", "-q", "-c", branch, `origin/${base}`]);
  syncSubmodules(repo);
  git(repo, ["push", "-q", "-u", "origin", branch]);
  return { branch, base };
}

// next-ticket's start, for a spec: the branch (new, or the one a stopped run
// pushed), the assignee, In Progress, and the examples still to do.
function startCommand({ repository, issue, dir, repo }) {
  const number = issueNumber(issue);
  if (!Object.hasOwn(PROFILES, repository)) {
    return stopped(
      `${repository} has no test-first profile in tdd.mjs, so #${number}'s spec cannot be built there.`,
      "Someone adds the repository's test commands to PROFILES in tdd.mjs, or refines the issue again on the plan flow.",
    );
  }
  const dirty = changedPaths(repo);
  if (dirty.length > 0) {
    return stopped(
      `The run's checkout has uncommitted paths before #${number}'s build: ${someOf(dirty)}.`,
      "Someone commits or removes those paths in the run's checkout.",
    );
  }
  try {
    const read = ghJson(runProcess, ["issue", "view", String(number), "--repo", repository, "--json", "title,body,assignees"], `#${number}`);
    const me = ghJson(runProcess, ["api", "user"], "the signed-in login").login;
    const others = read.assignees.map(({ login }) => login).filter((login) => login !== me);
    if (others.length > 0) {
      return stopped(`#${number} is assigned to ${others.join(", ")}, so another person owns the work.`, "The assignee hands the issue back.");
    }
    const examples = examplesFrom(read.body);
    const { branch, base } = branchFor(repo, { repository, number, title: read.title });
    const assigned = runProcess("gh", ["issue", "edit", String(number), "--repo", repository, "--add-assignee", "@me"]);
    if (assigned.status !== 0) {
      throw new Error(`assigning #${number} failed: ${replyLine(assigned)}`);
    }
    inStatus(runProcess, { repository, issue: number, project: linkedProject(runProcess, repository), name: "In Progress" });
    const range = `origin/${base}..HEAD`;
    const done = doneIds(git(repo, ["log", "--format=%(trailers:key=Example,valueonly)", range]));
    const cycles = cycleCounts(git(repo, ["log", "--format=%(trailers:key=Cycle,valueonly)", range]));
    const state = newState({ issue: number, repository, branch, base, examples, done, cycles });
    mkdirSync(join(dir, "turns"), { recursive: true });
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
  const after = abandoned(state);
  discard(repo, nextTurn(after).state === "blocked" ? `origin/${state.branch}` : state.pending.base);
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

// The tester's case turn: only the test folders changed, exactly one new
// case, and that case, and only that case, fails. A red test is committed,
// never pushed: it goes out with the change that makes it pass.
function redCheck({ repo, profile, state, turn }) {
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
  const shape = caseVerdict({ cases, scenes, tagged, id: turn.id });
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
    if (scene) {
      const result = exec(repo, profile.smoke(godot()));
      smoke = { failing: failingSmoke(result.output), output: result.output };
    } else {
      own = run(repo, profile.unitOf(turn.id));
    }
  }
  const verdict = redVerdict({ scene, build, all, own, smoke, id: turn.id });
  if (verdict.outcome !== "red") {
    return verdict;
  }
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", `Test ${turn.id}: ${turn.name} (#${state.issue})`]);
  return { ...verdict, sha: git(repo, ["rev-parse", "HEAD"]) };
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

// The implementer's turn: the tests untouched, every gate green. The green
// commit carries `Cycle: <id>`, so a later run counts the example's passing cases.
function greenCheck({ repo, profile, state, turn }) {
  const changed = changedPaths(repo);
  if (changed.length === 0) {
    return wrong("the implementer changed nothing.");
  }
  const touched = insideTests(changed, profile.tests);
  if (touched.length > 0) {
    return wrong(`the implementer changed the tests, which only the tester may do: ${someOf(touched)}.`);
  }
  const failed = gatesFail(repo, profile);
  if (failed) {
    return wrong(failed);
  }
  const example = state.examples.find(({ id }) => id === turn.id);
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", `Pass ${turn.id} case ${example.cycles + 1}: ${turn.name} (#${state.issue})`, "-m", `Cycle: ${turn.id}`]);
  // ASSUMPTION: a run that dies between this push and the state write leaves
  // origin ahead of the turn's base; the next start reads the trailer back
  // from origin and goes on from there.
  try {
    const head = pushed(repo, state.branch);
    return { outcome: "green", detail: `the case passes with every gate green`, sha: head };
  } catch (error) {
    return { outcome: "blocked", detail: `the workflow could not push the green commit: ${error.message}` };
  }
}

// The refactorer's turn: the tests untouched and every gate green, or the
// change is thrown away and the green code stays. Judged from the checkout,
// so a turn that declared "unchanged" but changed files is judged the same.
function refactorCheck({ repo, profile, state, said }) {
  const changed = changedPaths(repo);
  if (changed.length === 0) {
    return { outcome: "unchanged", detail: oneLine(said.summary, 400) || "the refactorer changed nothing." };
  }
  const touched = insideTests(changed, profile.tests);
  if (touched.length > 0) {
    return wrong(`the refactorer changed the tests, which stay as the tester wrote them: ${someOf(touched)}.`);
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

function verdictOf({ repo, profile, state, turn, said }) {
  const args = { repo, profile, state, turn, said };
  if (turn.role === "refactor") {
    return refactorCheck(args);
  }
  if (said.outcome === "blocked") {
    return { outcome: "blocked", detail: oneLine(said.summary, 900) };
  }
  if (turn.role === "implement") {
    return said.outcome === "handback" ? { outcome: "handback", detail: oneLine(said.summary, 900) } : greenCheck(args);
  }
  return said.outcome === "covered" ? coveredCheck(args) : redCheck(args);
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
  const verdict = verdictOf({ repo, profile, state, turn, said: declared(result) });
  if (["wrong", "blocked", "handback"].includes(verdict.outcome)) {
    discard(repo, state.pending.base);
  }
  const recorded = recordTurn(state, verdict);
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

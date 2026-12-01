// The script nodes of the spec path's build (tdd.mjs says what it is). Each
// command runs git, gh, dotnet or Godot in the run's checkout, hands the
// results to tdd.mjs to judge, and prints JSON for its node's output_format.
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
import { runProcess } from "./discoveries.mjs";
import { changedPaths } from "./pbi.mjs";
import {
  abandoned,
  begin,
  branchName,
  doneIds,
  examplesFrom,
  insideTests,
  lineCounts,
  newState,
  nextExample,
  outsideTests,
  PROFILES,
  recordTurn,
  redVerdict,
  refactorVerdict,
  tail,
  testCounts,
} from "./tdd.mjs";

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
// back to: HEAD keeps the turn's earlier commits, origin/<branch> drops a
// test commit that never went green.
function discard(repo, to = "HEAD") {
  git(repo, ["reset", "-q", "--hard", to]);
  git(repo, ["clean", "-fdq"]);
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
    return { branch: heads[0], base };
  }
  const branch = branchName(number, title);
  git(repo, ["switch", "-q", "-c", branch, `origin/${base}`]);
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
    const trailers = git(repo, ["log", "--format=%(trailers:key=Example,valueonly)", `origin/${base}..HEAD`]);
    const state = newState({ issue: number, branch, examples, done: doneIds(trailers) });
    mkdirSync(dir, { recursive: true });
    writeJson(statePath(dir), state);
    for (const { id, text } of examples) {
      writeFileSync(join(dir, `${id}.md`), `${text}\n`);
    }
    const left = state.examples.filter(({ done }) => !done).length;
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
  discard(repo, nextExample(after).state === "blocked" ? `origin/${state.branch}` : state.pending.base);
  writeJson(statePath(dir), after);
  return after;
}

function nextCommand({ dir, repo }) {
  const state = settled(dir, repo);
  const next = nextExample(state);
  const file = next.state === "run" ? join(dir, `${next.id}.md`) : "";
  if (next.state === "run") {
    writeJson(statePath(dir), begin(state, { ...next, base: git(repo, ["rev-parse", "HEAD"]) }));
  }
  return JSON.stringify({ phase: "", id: "", name: "", model: "", test: "", failures: "", blocked: "", ...next, file });
}

const wrong = (detail) => ({ outcome: "wrong", detail });
const trait = (id) => new RegExp(`Trait\\(\\s*"Example"\\s*,\\s*"${id}"\\s*\\)`, "u");

// The smoke checks a change touches: a scene in Game/Smoke/, or the script of one.
function smokeChecks(repo, changed) {
  const names = changed
    .filter((path) => path.startsWith("Game/Smoke/") && /\.(cs|tscn)$/u.test(path))
    .map((path) => basename(path).replace(/\.(cs|tscn)$/u, ""))
    .filter((name) => existsSync(join(repo, "Game", "Smoke", `${name}.tscn`)));
  return [...new Set(names)];
}

function smokeResult(repo, profile, checks) {
  const run = exec(repo, profile.smoke(godot()));
  const failing = checks.filter((check) => run.output.includes(`${check} never printed SMOKE OK`));
  if (!run.ok && failing.length === 0) {
    return { problem: `the smoke run failed before the example's checks ran: ${tail(run.output, 800)}` };
  }
  return { checks, failing };
}

// The test writer's turn: only test folders changed, the example's tests are
// tagged, and they fail. A red test is committed, never pushed: it goes out
// with the change that makes it pass.
function redCheck({ repo, profile, state, turn }) {
  const changed = changedPaths(repo);
  if (changed.length === 0) {
    return wrong("the test writer changed nothing");
  }
  const stray = outsideTests(changed, profile.tests);
  if (stray.length > 0) {
    return wrong(`the test writer changed paths outside the test folders: ${someOf(stray)}`);
  }
  const tagged = changed.filter(
    (path) =>
      path.startsWith("UnitTests/") &&
      path.endsWith(".cs") &&
      existsSync(join(repo, path)) &&
      trait(turn.id).test(readFileSync(join(repo, path), "utf8")),
  );
  const checks = smokeChecks(repo, changed);
  if (tagged.length + checks.length === 0) {
    return wrong(`no changed test carries [Trait("Example", "${turn.id}")], and no smoke check in Game/Smoke/ changed`);
  }
  const format = exec(repo, profile.format);
  if (!format.ok) {
    return wrong(`dotnet format failed: ${tail(format.output, 800)}`);
  }
  const build = exec(repo, profile.compile);
  let unit = null;
  let smoke = null;
  if (build.ok && tagged.length > 0) {
    unit = testCounts(exec(repo, profile.unit(turn.id)).output);
  }
  if (build.ok && checks.length > 0) {
    smoke = smokeResult(repo, profile, checks);
    if (smoke.problem) {
      return wrong(smoke.problem);
    }
  }
  const verdict = redVerdict({ build, unit, smoke });
  if (verdict.outcome !== "red") {
    return verdict;
  }
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", `Test ${turn.id}: ${turn.name} (#${state.issue})`]);
  return { ...verdict, test: git(repo, ["rev-parse", "HEAD"]) };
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
// commit carries `Example: <id>`, which is how a later run knows it is done.
function greenCheck({ repo, profile, state, turn }) {
  const changed = changedPaths(repo);
  if (changed.length === 0) {
    return wrong("the implementer changed nothing");
  }
  const touched = insideTests(changed, profile.tests);
  if (touched.length > 0) {
    return wrong(`the implementer changed the tests, which only the test writer may do: ${someOf(touched)}`);
  }
  const failed = gatesFail(repo, profile);
  if (failed) {
    return wrong(failed);
  }
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", `${turn.name} (#${state.issue})`, "-m", `Example: ${turn.id}`]);
  // ASSUMPTION: a run that dies between this push and the state write leaves
  // origin ahead of the turn's base, so the next push here is refused and the
  // root blocks; the next start reads the trailer back from origin and goes on.
  try {
    const head = pushed(repo, state.branch);
    return { outcome: "green", detail: `${turn.id} passes with every gate green at ${head.slice(0, 8)}` };
  } catch (error) {
    return { outcome: "blocked", detail: `the workflow could not push the green commit: ${error.message}` };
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

function checkCommand({ dir, repo, repository, result }) {
  const state = readJson(statePath(dir));
  const turn = nextExample(state);
  if (turn.state !== "run" || state.pending?.id !== turn.id || state.pending?.phase !== turn.phase) {
    throw new Error(`no ${turn.id ?? ""} turn is waiting for its check: the examples are ${turn.state}`);
  }
  const profile = profileOf(repository);
  const said = declared(result);
  // A commit the session made, though its prompt forbids one, becomes a
  // change in the tree again, so the checks below see all of its work.
  git(repo, ["reset", "-q", state.pending.base]);
  let verdict;
  if (said.outcome === "blocked") {
    verdict = { outcome: "blocked", detail: said.summary };
  } else {
    verdict = turn.phase === "test" ? redCheck({ repo, profile, state, turn }) : greenCheck({ repo, profile, state, turn });
  }
  if (verdict.outcome === "wrong" || verdict.outcome === "blocked") {
    discard(repo);
  }
  const recorded = recordTurn(state, { id: turn.id, phase: turn.phase, model: turn.model, ...verdict });
  writeJson(statePath(dir), recorded);
  const after = nextExample(recorded);
  if (after.state === "blocked") {
    discard(repo, `origin/${state.branch}`);
  }
  return JSON.stringify({ id: turn.id, phase: turn.phase, outcome: verdict.outcome, detail: verdict.detail });
}

// The example loop's until_bash: exit 0 once no turn is left to run.
function leftCommand({ dir }) {
  return { out: "", code: nextExample(readJson(statePath(dir))).state === "run" ? 1 : 0 };
}

// Runs after the loop however it ended, so a last turn that crashed is
// counted and its leftovers cleared here. Turns still left mean the loop
// stopped early (Archon failed an iteration, or max_iterations ran out).
// It always prints a state, since the step reads it on every spec build.
function statusCommand({ dir, repo }) {
  if (!existsSync(statePath(dir))) {
    return JSON.stringify({ state: "blocked", blocked: "The spec build never started; the start step says why." });
  }
  const next = nextExample(settled(dir, repo));
  if (next.state === "run") {
    return JSON.stringify({
      state: "blocked",
      blocked: `The example loop stopped with ${next.id} still to ${next.phase === "test" ? "test" : "implement"}; the run's log says why.`,
    });
  }
  return JSON.stringify({ state: next.state, blocked: next.blocked ?? "" });
}

// The refactor stands only with the tests untouched, the code no larger and
// every gate green; otherwise it is thrown away and the green code stays.
// It is judged from the checkout, so a refactor session that failed or
// declared nothing is judged the same way.
function refactored(repo, state, profile) {
  // Every green commit is on origin, so the refactor started there. A commit
  // the session made becomes a change in the tree again.
  git(repo, ["reset", "-q", `origin/${state.branch}`]);
  const changed = changedPaths(repo);
  if (changed.length === 0) {
    return { refactor: "unchanged", detail: "the refactor changed nothing" };
  }
  const reject = (detail) => {
    discard(repo);
    return { refactor: "discarded", detail };
  };
  const touched = insideTests(changed, profile.tests);
  if (touched.length > 0) {
    return reject(`the refactor changed the tests: ${someOf(touched)}`);
  }
  git(repo, ["add", "-A"]);
  const verdict = refactorVerdict(lineCounts(git(repo, ["diff", "--cached", "--numstat"]), profile.tests));
  if (!verdict.keep) {
    return reject(verdict.detail);
  }
  const failed = gatesFail(repo, profile);
  if (failed) {
    return reject(`the refactor broke a gate: ${failed}`);
  }
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", `Simplify the code for #${state.issue}`]);
  return { refactor: "kept", detail: verdict.detail };
}

// Judges the refactor, then checks the checkout is clean and origin holds
// its head. Like status, it always prints a result for the step to read.
function finishCommand({ dir, repo, repository }) {
  const print = (outcome, refactor, blocked, unblocksWhen, summary = blocked) =>
    JSON.stringify({ outcome, refactor, blocked, unblocks_when: unblocksWhen, summary });
  if (!existsSync(statePath(dir))) {
    return print("blocked", "none", "The spec build never started.", "The start step's message says what to fix.");
  }
  const state = readJson(statePath(dir));
  const next = nextExample(state);
  if (next.state !== "done") {
    return print(
      "blocked",
      "none",
      next.blocked || `#${state.issue}'s examples are not all built.`,
      "The example loop's verdicts say what to fix.",
    );
  }
  try {
    const { refactor, detail } = refactored(repo, state, profileOf(repository));
    const dirty = changedPaths(repo);
    if (dirty.length > 0) {
      discard(repo);
      return print("blocked", refactor, `#${state.issue}'s build left uncommitted paths: ${someOf(dirty)}.`, "Someone reads the run's log.");
    }
    const head = pushed(repo, state.branch);
    return print("ready", refactor, "", "", `${state.branch} is pushed at ${head.slice(0, 8)}; refactor ${refactor}: ${detail}`);
  } catch (error) {
    discard(repo, `origin/${state.branch}`);
    return print(
      "blocked",
      "none",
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

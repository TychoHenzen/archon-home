// What the tests of the spec build's whole check (tdd-cli.test.mjs) share: a
// checkout on a branch at the turn of a role, a profile whose commands are
// named and never run, and a runner that answers for each of them at once, so
// no test spawns a gate, waits on a clock, or depends on how long node takes
// to start on a busy machine. The git calls of the check itself are real,
// which is why each test starts from a copy of one checkout.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after } from "node:test";
import { commitAll, git, initRepo, scratch } from "../../../archon-shared/scripts/testing.mjs";
import { examplesFrom } from "../spec.mjs";
import { checkCommand, nextCommand } from "../tdd-cli.mjs";
import { RanOut, ranOutOfTime } from "../tdd-gates.mjs";
import { GATE_LIMIT_MS, newState, PROFILES, recordTurn } from "../tdd.mjs";

export const MINUTE = 60 * 1000;
export const BRANCH = "codex/5-boxes";
// A saved expected-output file the build records again, and the tester's
// words of the issue that call for it.
export const SAVED_FILE = "UnitTests/Snapshots/box.json";
export const WORDS = "one box shows";
export const TEST_FILE = 'class BoxTests\n{\n    [Fact]\n    [Trait("Example", "E1")]\n    public void ShowsOneBox() {}\n}\n';

const FAKE = "test/fake-gates";
const BODY = `<!-- archon:spec kind=feature -->\n\n## Request\n\nBoxes.\n\n## Examples\n\n### E1: one box\n\n- Observe: one box shows\n\n## Acceptance criteria\n\n- [ ] E1: one box\n`;

// A profile with write-off's shape: a formatter and three gates, a record
// command and saved files. The runner answers for each command, so the
// program they name does not exist.
export function fakeProfile() {
  const at = (name) => ["gate", [name]];
  return {
    limit: GATE_LIMIT_MS,
    tests: ["UnitTests/", "Game/Smoke/"],
    saved: ["UnitTests/Snapshots/"],
    record: at("record"),
    format: at("format"),
    compile: at("compile"),
    unit: at("unit-tests"),
    unitOf: () => at("example-tests"),
    smoke: () => at("smoke"),
    gates: () => [at("build"), at("unit-tests"), at("smoke")],
  };
}

// How a command ends on one call of the runner: `entry` is one ending, or an
// array of them, one for each call in turn and the last for every call after.
const endingOf = (entry, call) => (Array.isArray(entry) ? entry[Math.min(call, entry.length - 1)] : entry);

// Whether a command with `ending` runs past `limit` and so is ended.
const runsOut = (ending, limit) => ending === "hang" || (ending.minutes ?? 0) * MINUTE > limit;

// A command runner that answers at once for each fakeProfile command and
// spawns nothing. `plan` maps a command's name to how it ends: "hang" (it
// never exits, so its limit ends it), "fail" (it exits with an error), or an
// object: { minutes } (it takes that long, and its limit ends it when the
// limit is shorter), { ok: false }, { output } (what it prints) and { writes }
// (a file it leaves in the checkout). A command the plan leaves out passes at
// once. An ended command throws RanOut as exec does, with ranOutOfTime's text
// over `<name> started`. `ran` lists every command it was asked to run, in
// order, with its limit.
export function fakeRunner(plan = {}) {
  const ran = [];
  const run = (repo, command, limit) => {
    const name = command[1][0];
    const ending = endingOf(plan[name] ?? {}, ran.filter(([other]) => other === name).length);
    ran.push([name, limit]);
    if (runsOut(ending, limit)) {
      throw new RanOut(ranOutOfTime(command, limit, `${name} started`));
    }
    if (ending.writes) {
      mkdirSync(dirname(join(repo, ending.writes)), { recursive: true });
      writeFileSync(join(repo, ending.writes), "{}\n");
    }
    return { ok: ending !== "fail" && ending.ok !== false, output: ending.output ?? `${name} started\n${name} finished\n` };
  };
  return { run, ran };
}

export const names = (runner) => runner.ran.map(([name]) => name);

// The folder that holds a checkout on a branch and the bare origin it pushes
// to, built once for every test. Building them is a dozen git calls, which
// take seconds each on a busy machine, so each test copies the folder. The
// checkout names its origin by a path relative to itself, so a copy needs no
// call to point it at its own origin.
let template = null;
const cleanups = [];
after(() => {
  for (const clean of cleanups) {
    clean();
  }
});

function templateRoot() {
  if (!template) {
    const own = { after: (clean) => cleanups.push(clean) };
    const root = scratch(own, "tdd-template-");
    const origin = join(root, "origin");
    mkdirSync(origin);
    git(origin, ["init", "-q", "--bare"]);
    const repo = initRepo(own, "tdd-checkout-");
    writeFileSync(join(repo, "README.md"), "boxes\n");
    commitAll(repo);
    git(repo, ["switch", "-q", "-c", BRANCH]);
    git(repo, ["remote", "add", "origin", origin]);
    git(repo, ["push", "-q", "-u", "origin", BRANCH]);
    git(repo, ["remote", "set-url", "origin", "../origin"]);
    cpSync(repo, join(root, "repo"), { recursive: true });
    template = root;
  }
  return template;
}

export const saved = (run) => JSON.parse(readFileSync(join(run.dir, "state.json"), "utf8"));

// A checkout on a branch with a bare origin and a state folder at the turn
// of `role`, with that turn begun, as the node `next` leaves it. `base` is the
// commit the turn began from.
export function turnOf(t, role, profile) {
  PROFILES[FAKE] = profile;
  t.after(() => {
    delete PROFILES[FAKE];
  });
  const root = scratch(t, "tdd-turn-");
  cpSync(templateRoot(), root, { recursive: true });
  const repo = join(root, "repo");
  const dir = scratch(t, "tdd-state-");
  mkdirSync(join(dir, "turns"));
  let state = newState({ issue: 5, repository: FAKE, branch: BRANCH, base: "main", examples: examplesFrom(BODY), done: new Set() });
  const verdicts = { implement: ["red"], refactor: ["red", "green"] }[role] ?? [];
  for (const outcome of verdicts) {
    state = recordTurn(state, { outcome, detail: `${outcome} detail`, sha: "aaaa1111" });
  }
  writeFileSync(join(dir, "state.json"), JSON.stringify(state));
  const next = JSON.parse(nextCommand({ dir, repo }));
  assert.deepEqual([next.state, next.role], ["run", role]);
  const run = { repo, origin: join(root, "origin"), dir };
  return { ...run, base: saved(run).pending.base };
}

// The check's verdict on the turn, with `said` as the session's declaration.
// The check reads the declaration from a file, as the check node hands it
// over, so the declaration goes to attempt.json in the turn-state folder.
export function verdictOf(run, said, runner) {
  const result = join(run.dir, "attempt.json");
  writeFileSync(result, JSON.stringify(said));
  return JSON.parse(checkCommand({ dir: run.dir, repo: run.repo, repository: FAKE, result, run: runner.run }));
}

export function changeCode(run) {
  mkdirSync(join(run.repo, "Core"), { recursive: true });
  writeFileSync(join(run.repo, "Core", "Box.cs"), "class Box {}\n");
}

// The tester named words of the issue that call for a saved file to change,
// so a gate's failure may be answered by recording the saved files again.
export function nameWords(run) {
  const state = saved(run);
  state.examples[0].rerecord = WORDS;
  writeFileSync(join(run.dir, "state.json"), JSON.stringify(state));
}

// The spec path's build (owner, 2026-12-01): formal test-driven development
// by three sessions that take turns, one small step per turn.
//
//   - The tester adds one failing test case (red), or declares the example
//     covered once passing tests pin everything it says.
//   - The implementer writes the least code that makes that case pass
//     (green), or hands a test that asks for too much back to the tester.
//   - The refactorer then improves the design with every test still green,
//     towards a known pattern only where the code already shows the smell
//     that pattern removes.
//
// Each role is one session for the whole build (`context: same` in
// pbi-tdd-example.yaml), so it remembers its own earlier turns. What the
// other two did since reaches it through the brief this module writes for
// every turn. Scripts, not the sessions, judge each turn from the checkout
// (tdd-checks.mjs).
//
// This module holds the turn state, a plain object the workflow keeps in its
// artifacts folder. tdd-cli.mjs runs git, dotnet and Godot.
import { examplesOf } from "./spec.mjs";

export const ROLE_NAMES = { test: "tester", implement: "implementer", refactor: "refactorer" };

// Tries per turn, all in the role's one session, each told why the last one
// was thrown away. A tester or implementer that runs out blocks the example.
// A refactorer that runs out is skipped, since the code it started from is
// green and pushed.
export const TRIES = { test: 3, implement: 3, refactor: 2 };

// ASSUMPTION: an example that needs more red-green cycles than this is too
// big for one example, or its tests are too small to ever finish it. Either
// way the owner should look, so it blocks.
export const MAX_CYCLES = 12;

// How many verdicts the state keeps for the briefs.
const LOG_SIZE = 40;

// ASSUMPTION: the pilot runs on write-off alone (owner, 2026-12-01), so its
// commands live here; a spec root in another repository stops at start with
// "no test-first profile" until one is added.
const GODOT = "C:/Development/Godot_v4.7.1-stable_mono_win64/Godot_v4.7.1-stable_mono_win64_console.exe";

const UNIT = ["test", "UnitTests/WriteOff.UnitTests.csproj", "-c", "Release", "--no-build", "-nologo"];

export const PROFILES = {
  "TychoHenzen/write-off": {
    // What the tester may change, and the implementer and refactorer may not.
    tests: ["UnitTests/", "Game/Smoke/"],
    format: ["dotnet", ["format", "WriteOff.sln", "--exclude", "addons/"]],
    compile: ["dotnet", ["build", "WriteOff.sln", "-c", "Release", "-nologo", "-v:q"]],
    unit: ["dotnet", UNIT],
    unitOf: (id) => ["dotnet", [...UNIT, "--filter", `Example=${id}`]],
    smoke: (godot = GODOT) => ["node", ["tools/godot-smoke/smoke.mjs", `--godot=${godot}`, "--copy-sidecars"]],
    // The required CI jobs, in the order CI's own log would fail them. The
    // format job is met by formatting before them.
    gates: (godot = GODOT) => [
      ["dotnet", ["build", "WriteOff.sln", "-c", "Release", "-warnaserror", "-nologo", "-v:q"]],
      ["dotnet", ["test", "UnitTests/WriteOff.UnitTests.csproj", "-c", "Release", "-nologo", "-p:CollectCoverage=true"]],
      ["node", ["tools/godot-smoke/smoke.mjs", `--godot=${godot}`, "--copy-sidecars"]],
    ],
  },
};

const EXAMPLE = /^### (E\d+):[ \t]*(.*?)[ \t]*$/gmu;

// The spec's examples, each with the text under its `### E<n>: <name>` heading.
export function examplesFrom(body) {
  const section = examplesOf(body);
  const heads = [...section.matchAll(EXAMPLE)];
  const examples = heads.map((head, index) => ({
    id: head[1],
    name: head[2],
    text: section.slice(head.index, heads[index + 1]?.index ?? section.length).trim(),
  }));
  const ids = new Set(examples.map(({ id }) => id));
  if (ids.size !== examples.length) {
    throw new Error("the spec names an example twice");
  }
  return examples;
}

const trailerIds = (trailers) =>
  String(trailers)
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => /^E\d+$/u.test(line));

// The ids that `git log --format=%(trailers:key=Example,valueonly)` prints
// for the branch: the commit that closes an example carries its id, so a run
// that stopped resumes at the first example without one.
export const doneIds = (trailers) => new Set(trailerIds(trailers));

// The same for `Cycle`, which every green commit carries: how many cases of
// each example already pass.
export function cycleCounts(trailers) {
  const counts = {};
  for (const id of trailerIds(trailers)) {
    counts[id] = (counts[id] ?? 0) + 1;
  }
  return counts;
}

// `turn` is the step to take next. `tries` holds why each earlier try at it
// was thrown away; `tester` carries the tester's tries of this cycle through
// the implementer's turn, so a test handed back counts against them.
const turnOf = (role, tries = [], tester = []) => ({ role, tries, tester });

export function newState({ issue, repository, branch, base, examples, done, cycles = {} }) {
  if (examples.length === 0) {
    throw new Error(`#${issue}'s spec has no "### E<n>: <name>" example under ## Examples`);
  }
  return {
    issue,
    repository,
    branch,
    base,
    examples: examples.map(({ id, name }) => ({ id, name, done: done.has(id), cycles: cycles[id] ?? 0, blocked: "" })),
    turn: turnOf("test"),
    red: null,
    log: [],
    pending: null,
  };
}

const current = (state) => state.examples.find(({ done }) => !done);

// The next turn: who acts, on which example.
export function nextTurn(state) {
  const example = current(state);
  if (!example) {
    return { state: "done" };
  }
  if (example.blocked) {
    return { state: "blocked", id: example.id, blocked: example.blocked };
  }
  return { state: "run", role: state.turn.role, id: example.id, name: example.name };
}

const clip = (text, size) => {
  const flat = String(text).replace(/\s+/gu, " ").trim();
  return flat.length > size ? `${flat.slice(0, size - 3)}...` : flat;
};

function withExample(state, id, changes) {
  return { ...state, examples: state.examples.map((example) => (example.id === id ? { ...example, ...changes } : example)) };
}

// After the refactorer's turn, kept or not, the tester takes the next cycle,
// unless the example has used up its cycles.
function nextCycle(state, example) {
  const { cycles } = state.examples.find(({ id }) => id === example.id);
  if (cycles >= MAX_CYCLES) {
    const blocked =
      `${example.id} (${example.name}) of #${state.issue} took ${cycles} test cases without the tester declaring it covered, ` +
      "so it is probably too big for one example. The cases that pass are pushed.";
    return withExample({ ...state, turn: turnOf("test") }, example.id, { blocked });
  }
  return { ...state, turn: turnOf("test") };
}

// `outcome` is the check's verdict on the turn. The tester's turn ends red,
// covered, wrong or blocked; the implementer's green, handback, wrong or
// blocked; the refactorer's kept, unchanged or wrong. `sha` is the commit a
// red, green, covered or kept turn made.
export function recordTurn(state, { outcome, detail, sha = "" }) {
  const example = current(state);
  const { role, tries, tester } = state.turn;
  const where = `${example.id} (${example.name}) of #${state.issue}`;
  const log = [...state.log, { role, id: example.id, outcome, detail: clip(detail, 1500), sha }].slice(-LOG_SIZE);
  const next = { ...state, log, pending: null };
  const block = (blocked) => withExample({ ...next, red: null }, example.id, { blocked: clip(blocked, 900) });
  const spent = (all, who) => `The ${who} for ${where} failed ${all.length} tries in a row. The last: ${clip(all.at(-1), 400)}`;
  switch (`${role}:${outcome}`) {
    case "test:red":
      return { ...next, turn: turnOf("implement", [], tries), red: { sha, detail } };
    case "test:covered":
      return withExample({ ...next, turn: turnOf("test"), red: null }, example.id, { done: true });
    case "implement:green":
      return withExample({ ...next, turn: turnOf("refactor"), red: null }, example.id, { cycles: example.cycles + 1 });
    case "implement:handback": {
      const again = [...tester, `the implementer handed your test back: ${detail}`];
      return again.length >= TRIES.test ? block(spent(again, "tester")) : { ...next, turn: turnOf("test", again), red: null };
    }
    case "refactor:kept":
    case "refactor:unchanged":
      return nextCycle(next, example);
    case "test:wrong":
    case "implement:wrong":
    case "refactor:wrong": {
      const again = [...tries, detail];
      if (again.length < TRIES[role]) {
        return { ...next, turn: { ...state.turn, tries: again } };
      }
      return role === "refactor" ? nextCycle(next, example) : block(spent(again, ROLE_NAMES[role]));
    }
    case "test:blocked":
    case "implement:blocked":
      return block(`The ${ROLE_NAMES[role]} for ${where} stopped: ${detail}`);
    default:
      throw new Error(`the ${ROLE_NAMES[role]}'s turn cannot end "${outcome}"`);
  }
}

// The turn a session is about to take, kept until its check records a
// verdict. A session that fails, or a check that throws, leaves it standing.
// `base` is the commit the turn started from: whatever the session did,
// committed or not, is judged and thrown away against it.
export const begin = (state, { base }) => ({
  ...state,
  pending: { role: state.turn.role, id: current(state).id, base },
});

// A turn that never reached its verdict counts as a failed try, so a crashing
// session cannot loop on the same turn forever. The caller throws its
// leftovers away.
export function abandoned(state) {
  if (!state.pending) {
    return state;
  }
  const detail = "the turn ended before its check recorded a verdict, so its changes were thrown away";
  return recordTurn(state, { outcome: "wrong", detail });
}

const DID = {
  "test:red": "added a failing test",
  "test:covered": "declared the example covered",
  "test:wrong": "had a test thrown away",
  "test:blocked": "stopped the build",
  "implement:green": "made the failing test pass",
  "implement:wrong": "had a change thrown away",
  "implement:handback": "handed the test back to the tester",
  "implement:blocked": "stopped the build",
  "refactor:kept": "refactored",
  "refactor:unchanged": "left the code as it was",
  "refactor:wrong": "had a refactor thrown away",
};

function newsLine({ role, id, outcome, detail, sha }) {
  const commit = sha ? ` in commit ${sha.slice(0, 8)}` : "";
  return `- The ${ROLE_NAMES[role]} ${DID[`${role}:${outcome}`] ?? outcome} on ${id}${commit}: ${clip(detail, 400)}`;
}

// What the other two roles did since this role last acted, newest last.
function news(state, role) {
  const mine = state.log.findLastIndex((entry) => entry.role === role);
  const since = state.log.slice(mine + 1).slice(-8);
  if (since.length > 0) {
    return since.map(newsLine);
  }
  return [mine === -1 ? "Nothing yet: this is the build's first turn." : "Nothing: the turn below is yours again."];
}

const TASK = {
  test: (state, example) =>
    example.cycles === 0
      ? `Add the one test case that starts ${example.id}: its simplest case, failing.`
      : `Add the one next failing test case for ${example.id}, or declare ${example.id} covered when its ${example.cycles} passing case(s) already pin everything the example says.`,
  implement: (state) =>
    `Make the tester's failing test pass with the least code. The test is in commit ${state.red.sha.slice(0, 8)} (\`git show ${state.red.sha}\`). The check saw: ${state.red.detail}`,
  refactor: (state) =>
    "The implementer just made a test pass. Read the production code this branch has changed so far " +
    `(\`git diff origin/${state.base}...HEAD -- . ":!UnitTests" ":!Game/Smoke"\`), find the worst smell in it, and remove that smell with one refactoring. When no smell is worth a change, change nothing.`,
};

// The brief for the turn nextTurn names: what happened since the role last
// acted, what this turn asks, and why an earlier try was thrown away.
export function briefFor(state, { file, head }) {
  const example = current(state);
  const { role, tries } = state.turn;
  const lines = [
    `# Your turn as the ${ROLE_NAMES[role]}`,
    "",
    `Issue #${state.issue} in ${state.repository}, branch \`${state.branch}\`, checked out at ${head.slice(0, 8)}.`,
    `The example is ${example.id} (${example.name}); its text is in \`${file}\`. ${example.cycles} of its test cases pass so far.`,
    "",
    "## Since your last turn",
    "",
    ...news(state, role),
    "",
    "## This turn",
    "",
    TASK[role](state, example),
  ];
  if (tries.length > 0) {
    lines.push(
      "",
      `The workflow threw away your last try and reset the checkout to ${head.slice(0, 8)}, because ${tries.at(-1)}`,
      "",
      `This is try ${tries.length + 1} of ${TRIES[role]}.`,
    );
  }
  lines.push("", "The other sessions may have changed files since your last turn, so read a file again before you edit it.");
  return `${lines.join("\n")}\n`;
}

// codex/<n>-<slug>, as next-ticket's "Prepare and start" names a branch: under
// 64 characters, the slug lowercase ASCII from the title.
export function branchName(issue, title) {
  const prefix = `codex/${issue}-`;
  const slug = String(title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  const room = 63 - prefix.length;
  return `${prefix}${slug.slice(0, room).replace(/-+$/u, "") || "spec"}`;
}

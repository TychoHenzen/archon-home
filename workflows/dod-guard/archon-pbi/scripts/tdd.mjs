// The spec path's build (owner, 2026-12-01): formal test-driven development
// by three sessions that take turns, one small step per turn.
//
//   - The tester adds one failing test case (red), or declares the example
//     covered once passing tests pin everything it says. On the same turn
//     it rewrites or removes the existing cases the issue makes wrong, so
//     a changed requirement never leaves an old test in the build's way
//     (owner, 2026-12-07). When only a
//     rendered frame of the game can show what is left of the example, such
//     as a colour or a fade that a shader draws, the tester declares it
//     `frame` instead, and the implementer builds it with no failing test.
//     The render check after the build judges it from frames of the game.
//   - The implementer writes the least code that makes that case pass
//     (green), or hands a test that asks for too much back to the tester.
//   - The refactorer then improves the design with every test still green,
//     towards a known pattern only where the code already shows the smell
//     that pattern removes. It may refactor the tests as well, keeping the
//     same cases and what each expects (owner, 2026-12-07).
//
// Each role is one session for the whole build (`context: same` in
// pbi-tdd-example.yaml), so it remembers its own earlier turns. What the
// other two did since reaches it through the brief this module writes for
// every turn. Scripts, not the sessions, judge each turn from the checkout
// (tdd-checks.mjs).
//
// This module holds the turn state, a plain object the workflow keeps in its
// artifacts folder. tdd-cli.mjs runs git, dotnet and Godot. spec.mjs reads
// the examples from the issue body.

export const ROLE_NAMES = { test: "tester", implement: "implementer", refactor: "refactorer" };

// Tries per turn, all in the role's one session, each told why the last one
// was thrown away. A tester or implementer that runs out blocks the example.
// A refactorer that runs out is skipped, since the code it started from is
// green and pushed.
export const TRIES = { test: 3, implement: 3, refactor: 2 };

// The most passing test cases one example gets. Once an example has this
// many, the build closes it as done, notes that on the issue, and moves on to
// the next example, so the root still reaches its pull request. On
// 2026-12-03 write-off #68's build spent ten cycles on one example, adding
// one edge case at a time for over seven hours, and no pull request came of
// it.
// ASSUMPTION: three cases (the simplest, a second value that forces the real
// logic, and one edge the example names) pin what one example says; a fourth
// tests something the example does not state.
export const MAX_CYCLES = 3;

// How many verdicts the state keeps for the briefs.
const LOG_SIZE = 40;

// The repositories whose specs are built test first. Every other spec root
// takes the plain build (spec.mjs buildOf). The pilot ran on write-off alone
// from 2026-12-01. The owner ended it on 2026-12-16, because each test case
// took about 50 minutes and write-off #147 was still building after 16 hours.
// A repository listed here also needs its commands in PROFILES, which keeps
// write-off's so that a build already under way can finish.
export const TEST_FIRST = new Set();

const GODOT = "C:/Development/Godot_v4.7.1-stable_mono_win64/Godot_v4.7.1-stable_mono_win64_console.exe";

const UNIT = ["test", "UnitTests/WriteOff.UnitTests.csproj", "-c", "Release", "--no-build", "-nologo"];

// How long one command of a check (the formatter, a CI gate, or the tester's
// build and test runs) may run before the check stops it and judges the turn
// wrong, with the command's last output as the reason. On 2026-12-11 the
// check node alone had 20 minutes for all of a turn's gates, and write-off
// #141's E7 lost two implementer turns of 61 and 29 minutes to it, because
// Archon failed the run and the next run threw the turn's work away as a
// failed try. A command's own limit turns a hang into a judged try instead.
// The check node's limit in pbi-tdd-example.yaml must stay above the most
// commands one check runs times this (tdd-cli.test.mjs measures that count).
// ASSUMPTION: 30 minutes is about three times the 10 minutes the implementer's
// own unit-test run took on a busy machine, so it ends a hang without
// cutting off a slow run.
export const GATE_LIMIT_MS = 30 * 60 * 1000;

export const PROFILES = {
  "TychoHenzen/write-off": {
    // The most time one command of a check may take.
    limit: GATE_LIMIT_MS,
    // What the tester may change, and the implementer and refactorer may not.
    tests: ["UnitTests/", "Game/Smoke/"],
    // Saved expected-output files, inside the test folders: what a test
    // compares the code's output with, such as the ship seed 1234 generates.
    // No session can write one for code that does not exist yet, so when the
    // gates fail, the build records them again from the new code with
    // `record`, and keeps what changed only when the tester named the words
    // of the issue that call for it (owner, 2026-12-11, archon-home #90).
    saved: ["UnitTests/Generation/Snapshots/"],
    // ASSUMPTION: write-off's own command that writes every saved file again
    // from the code and exits 0. write-off has none yet (2026-12-11), so
    // until it adds this one, a change to a saved file stops the build as it
    // did before, and when the tester named the issue's words for the
    // change, the implementer's brief quotes the command's error.
    record: ["node", ["tools/snapshots/record.mjs"]],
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

// An example a stopped build left at MAX_CYCLES passing cases or more, with
// no closing commit, is closed at once: write-off #68's branch already holds
// ten `Cycle: E<n>` trailers for one example.
export function newState({ issue, repository, branch, base, examples, done, cycles = {} }) {
  if (examples.length === 0) {
    throw new Error(`#${issue}'s spec has no "### E<n>: <name>" example under ## Examples`);
  }
  const atCap = (id) => !done.has(id) && (cycles[id] ?? 0) >= MAX_CYCLES;
  return {
    issue,
    repository,
    branch,
    base,
    // `rerecord` holds the words of the issue the tester named as calling
    // for a saved expected-output file to change while the example is built.
    examples: examples.map(({ id, name }) => ({
      id,
      name,
      done: done.has(id) || atCap(id),
      cycles: cycles[id] ?? 0,
      blocked: "",
      rerecord: "",
    })),
    turn: turnOf("test"),
    red: null,
    log: [],
    pending: null,
    // The examples the cycle limit closed whose closing commit and issue note
    // are still to be made (tdd-cli.mjs closeCapped).
    capped: examples.map(({ id }) => id).filter(atCap),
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

// After the refactorer's turn, kept or not, the tester takes the next cycle.
// An example that has used up its cycles is closed as done instead, and the
// tester starts the next example.
function nextCycle(state, example) {
  const { cycles } = state.examples.find(({ id }) => id === example.id);
  const next = { ...state, turn: turnOf("test") };
  if (cycles >= MAX_CYCLES) {
    return withExample({ ...next, capped: [...(state.capped ?? []), example.id] }, example.id, { done: true });
  }
  return next;
}

// The note on the issue for an example the cycle limit closed.
export function cappedNote(state, id) {
  const { name, cycles } = state.examples.find((example) => example.id === id);
  return [
    `## ${id} closed at the cycle limit`,
    "",
    `${id} (${name}) reached the test-first build's limit of ${MAX_CYCLES} passing test cases before the tester declared it covered. ` +
      `The build marked ${id} done with its ${cycles} passing cases and went on to the next example, so #${state.issue} can reach its pull request.`,
    "",
    `If ${id} still needs a case its tests do not pin, name it in the pull request's review or in a new issue.`,
  ].join("\n");
}

// The closing commit's message for an example the cycle limit closed. Its
// `Example` trailer is how a later start, and submit, know the example is
// done, as a covered example's commit is.
export function cappedCommit(state, id) {
  const { name, cycles } = state.examples.find((example) => example.id === id);
  return [
    `Close ${id} at the cycle limit: ${name} (#${state.issue})`,
    `${id} has ${cycles} passing test cases, the most one example gets (MAX_CYCLES ${MAX_CYCLES}).\n\nExample: ${id}`,
  ];
}

// What closeCapped leaves when the push of the closing commits failed: each
// example open again and blocked, so the resolver reads why. The next start
// finds the same passing cases and closes them again.
function uncapped(state, problem) {
  const reopened = (state.capped ?? []).reduce(
    (current, id) =>
      withExample(current, id, {
        done: false,
        blocked: clip(`the workflow could not push the commit that closes ${id} of #${state.issue} at the cycle limit: ${problem}`, 900),
      }),
    state,
  );
  return { ...reopened, capped: [] };
}

// Makes the closing commit and the note for every example the cycle limit
// closed. `writer` makes the writes (tdd-cli.mjs capWriter): `commit` one
// empty commit from [subject, body], `push` the branch and return its head,
// `reset` the checkout to origin's branch, and `note` one issue comment.
// A failed push drops the closing commits and blocks the examples. A failed
// note stops nothing, because the closing commit says the same; the log, which
// the briefs read, records the failure.
export function closeCapped(state, writer) {
  const ids = state.capped ?? [];
  if (ids.length === 0) {
    return state;
  }
  let sha = "";
  try {
    for (const id of ids) {
      writer.commit(cappedCommit(state, id));
    }
    sha = writer.push(state.branch);
  } catch (error) {
    writer.reset(state.branch);
    return uncapped(state, error.message);
  }
  const entries = ids.map((id) => {
    let detail = `${id} has ${MAX_CYCLES} or more passing cases, the most one example gets`;
    try {
      writer.note({ repository: state.repository, issue: state.issue, body: cappedNote(state, id) });
    } catch (error) {
      detail += `; the note on #${state.issue} failed: ${clip(error.message, 300)}`;
    }
    return { role: "workflow", id, outcome: "capped", detail, sha };
  });
  return { ...state, capped: [], log: [...state.log, ...entries].slice(-LOG_SIZE) };
}

// `outcome` is the check's verdict on the turn. The tester's turn ends red,
// covered, frame, wrong or blocked; the implementer's green, built (on a
// frame turn), handback, wrong or blocked; the refactorer's kept, unchanged
// or wrong. `sha` is the commit a red, green, built, covered or kept turn
// made. `rerecord` is the words of the issue a red or frame turn named as
// calling for a saved expected-output file to change; they hold for the rest
// of the example, and a later turn that names others replaces them.
export function recordTurn(state, { outcome, detail, sha = "", rerecord = "" }) {
  const example = current(state);
  const { role, tries, tester } = state.turn;
  const where = `${example.id} (${example.name}) of #${state.issue}`;
  const log = [...state.log, { role, id: example.id, outcome, detail: clip(detail, 1500), sha }].slice(-LOG_SIZE);
  const next = { ...state, log, pending: null };
  const block = (blocked) => withExample({ ...next, red: null }, example.id, { blocked: clip(blocked, 900) });
  const spent = (all, who) => `The ${who} for ${where} failed ${all.length} tries in a row. The last: ${clip(all.at(-1), 400)}`;
  const named = rerecord ? { rerecord } : {};
  switch (`${role}:${outcome}`) {
    case "test:red":
      return withExample({ ...next, turn: turnOf("implement", [], tries), red: { sha, detail } }, example.id, named);
    case "test:covered":
      return withExample({ ...next, turn: turnOf("test"), red: null }, example.id, { done: true });
    // No test can show the rest of the example, so the implementer builds it
    // on a turn the tester's reason goes with. A wrong try keeps that reason,
    // and a handback drops it with the rest of the turn.
    case "test:frame":
      return withExample({ ...next, turn: { ...turnOf("implement", [], tries), frame: detail }, red: null }, example.id, named);
    case "implement:green":
      return withExample({ ...next, turn: turnOf("refactor"), red: null }, example.id, { cycles: example.cycles + 1 });
    // The built commit closes the example. No refactor follows, because no
    // test would catch a refactor that changed how the example looks.
    case "implement:built":
      return withExample({ ...next, turn: turnOf("test"), red: null }, example.id, { done: true });
    case "implement:handback": {
      const what = state.turn.frame ? "your frame declaration" : "your test";
      const again = [...tester, `the implementer handed ${what} back: ${detail}`];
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
  "test:frame": "found that only a rendered frame of the game can show the example",
  "test:wrong": "had a test thrown away",
  "test:blocked": "stopped the build",
  "implement:green": "made the failing test pass",
  "implement:built": "built the example for the render check, with no test",
  "implement:wrong": "had a change thrown away",
  "implement:handback": "handed the test back to the tester",
  "implement:blocked": "stopped the build",
  "refactor:kept": "refactored",
  "refactor:unchanged": "left the code as it was",
  "refactor:wrong": "had a refactor thrown away",
  "workflow:capped": "closed the example at the cycle limit",
};

// The workflow's own entries (closeCapped) are news to every role.
function newsLine({ role, id, outcome, detail, sha }) {
  const commit = sha ? ` in commit ${sha.slice(0, 8)}` : "";
  const who = ROLE_NAMES[role] ?? role;
  return `- The ${who} ${DID[`${role}:${outcome}`] ?? outcome} on ${id}${commit}: ${clip(detail, 400)}`;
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

// The tester is told how many cases the example has left, so it spends them
// on what the example says rather than on edge cases it does not.
function limitLine(example) {
  const number = example.cycles + 1;
  const last = number >= MAX_CYCLES ? ` It is the last: once it passes, the build closes ${example.id} as done.` : "";
  return ` ${example.id} gets at most ${MAX_CYCLES} passing cases, and this is case ${number} of ${MAX_CYCLES}.${last}`;
}

// The implementer is told whether the tester named words of the issue that
// let the build record a saved expected-output file again from its code.
function rerecordLine(state, example) {
  if (!example.rerecord) {
    return "";
  }
  return (
    ` The tester named these words of #${state.issue} as calling for saved expected output to change on ${example.id}: "${example.rerecord}".` +
    " When your change alters what a saved file holds, leave the file alone: the build records it again from your code and commits it with your change."
  );
}

const TASK = {
  test: (state, example) =>
    (example.cycles === 0
      ? `Add the one test case that starts ${example.id}: its simplest case, failing.`
      : `Add the one next failing test case for ${example.id}, or declare ${example.id} covered when its ${example.cycles} passing case(s) already pin everything the example says.`) +
    ` When only a rendered frame of the game can show what is left of ${example.id}, declare \`frame\` instead.` +
    ` When an existing test expects what #${state.issue} changes or removes, rewrite or remove it on this turn and say so in \`retired\`.` +
    ` When ${example.id} changes what a saved expected-output file holds, such as a generated ship a test compares with a committed file, quote in \`rerecord\` the words of #${state.issue} that call for that change.` +
    limitLine(example),
  implement: (state, example) =>
    (state.turn.frame
      ? `The tester found that only a rendered frame of the game can show what is left of ${example.id}, so no test pins it. The tester said: ${state.turn.frame} ` +
        `Build that in production code, so a player in the game sees it. After the build, the render check renders the game before and after your change, and a reviewer judges from those frames whether they show ${example.id}.`
      : `Make the tester's failing test pass with the least code. The test is in commit ${state.red.sha.slice(0, 8)} (\`git show ${state.red.sha}\`). The check saw: ${state.red.detail}`) +
    rerecordLine(state, example),
  refactor: (state) =>
    "The implementer just made a test pass. Read the code and the tests this branch has changed so far " +
    `(\`git diff origin/${state.base}...HEAD\`), find the worst smell in them, and remove that smell with one refactoring. ` +
    "You may refactor the tests too, as long as every case still expects what it expected. When no smell is worth a change, change nothing.",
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

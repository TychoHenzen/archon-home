// The turn state, a plain object the workflow keeps in its artifacts folder:
// who takes the next turn, what its verdict changes, and the closing of an
// example that reached the case limit.

import { ROLE_NAMES, TRIES, MAX_CYCLES, current, clip } from "./tdd-shared.mjs";

// How many verdicts the state keeps for the briefs.
const LOG_SIZE = 40;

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
    // are still to be made (tdd-state.mjs closeCapped).
    capped: examples.map(({ id }) => id).filter(atCap),
  };
}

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
// closed. `writer` makes the writes (tdd-files.mjs capWriter): `commit` one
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

// What a turn's end does to the state is read from `end`: the state before
// (`state`) and after the turn is logged (`next`), the example it worked on,
// the turn's `role`, `tries` and `tester` reasons, and the verdict's `detail`,
// `sha` and `named` rerecord words.
const exampleOf = ({ example, state }) => `${example.id} (${example.name}) of #${state.issue}`;

const blocked = ({ next, example }, why) =>
  withExample({ ...next, red: null }, example.id, { blocked: clip(why, 900) });

const spent = (end, all, who) =>
  `The ${who} for ${exampleOf(end)} failed ${all.length} tries in a row. The last: ${clip(all.at(-1), 400)}`;

function handedBack(end) {
  const { state, tester, detail, next } = end;
  const what = state.turn.frame ? "your frame declaration" : "your test";
  const again = [...tester, `the implementer handed ${what} back: ${detail}`];
  return again.length >= TRIES.test
    ? blocked(end, spent(end, again, "tester"))
    : { ...next, turn: turnOf("test", again), red: null };
}

function wrongTry(end) {
  const { state, role, tries, detail, next, example } = end;
  const again = [...tries, detail];
  if (again.length < TRIES[role]) {
    return { ...next, turn: { ...state.turn, tries: again } };
  }
  return role === "refactor" ? nextCycle(next, example) : blocked(end, spent(end, again, ROLE_NAMES[role]));
}

const stopped = (end) => blocked(end, `The ${ROLE_NAMES[end.role]} for ${exampleOf(end)} stopped: ${end.detail}`);

const settled = (end) => nextCycle(end.next, end.example);

// What the check's verdict, `<role>:<outcome>`, does.
const MOVES = {
  "test:red": ({ next, example, tries, detail, sha, named }) =>
    withExample({ ...next, turn: turnOf("implement", [], tries), red: { sha, detail } }, example.id, named),
  "test:covered": ({ next, example }) =>
    withExample({ ...next, turn: turnOf("test"), red: null }, example.id, { done: true }),
  // No test can show the rest of the example, so the implementer builds it on
  // a turn the tester's reason goes with. A wrong try keeps that reason, and a
  // handback drops it with the rest of the turn.
  "test:frame": ({ next, example, tries, detail, named }) =>
    withExample(
      { ...next, turn: { ...turnOf("implement", [], tries), frame: detail }, red: null },
      example.id,
      named,
    ),
  "implement:green": ({ next, example }) =>
    withExample({ ...next, turn: turnOf("refactor"), red: null }, example.id, { cycles: example.cycles + 1 }),
  // The built commit closes the example. No refactor follows, because no test
  // would catch a refactor that changed how the example looks.
  "implement:built": ({ next, example }) =>
    withExample({ ...next, turn: turnOf("test"), red: null }, example.id, { done: true }),
  "implement:handback": handedBack,
  "refactor:kept": settled,
  "refactor:unchanged": settled,
  "test:wrong": wrongTry,
  "implement:wrong": wrongTry,
  "refactor:wrong": wrongTry,
  "test:blocked": stopped,
  "implement:blocked": stopped,
};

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
  const move = MOVES[`${role}:${outcome}`];
  if (!move) {
    throw new Error(`the ${ROLE_NAMES[role]}'s turn cannot end "${outcome}"`);
  }
  const log = [...state.log, { role, id: example.id, outcome, detail: clip(detail, 1500), sha }].slice(-LOG_SIZE);
  const next = { ...state, log, pending: null };
  const named = rerecord ? { rerecord } : {};
  return move({ state, example, next, role, tries, tester, detail, sha, named });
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

// The spec path's build (owner, 2026-12-01): test first, by two independent
// sessions per example. One writes a test the example would pass and nothing
// else; the other makes that test pass and may not touch the tests. Scripts,
// not the sessions, judge each turn: the test has to fail before the change
// (red), and every gate CI runs has to pass after it (green). Once every
// example is green, one refactor may only make the code smaller.
//
// This module holds the judgement and the turn state, a plain object the
// workflow keeps in its artifacts folder. tdd-cli.mjs runs git, dotnet and
// Godot and hands their results in.
import { examplesOf } from "./spec.mjs";

// Each turn gets two tries, the second on the stronger model and told why the
// first failed.
export const LADDER = ["medium", "large"];

const MODEL_NAMES = { medium: "sonnet", large: "opus" };

// ASSUMPTION: the pilot runs on write-off alone (owner, 2026-12-01), so its
// commands live here; a spec root in another repository stops at start with
// "no test-first profile" until one is added.
const GODOT = "C:/Development/Godot_v4.7.1-stable_mono_win64/Godot_v4.7.1-stable_mono_win64_console.exe";

export const PROFILES = {
  "TychoHenzen/write-off": {
    // What the test writer may change, and the implementer may not.
    tests: ["UnitTests/", "Game/Smoke/"],
    format: ["dotnet", ["format", "WriteOff.sln", "--exclude", "addons/"]],
    compile: ["dotnet", ["build", "WriteOff.sln", "-c", "Release", "-nologo", "-v:q"]],
    unit: (id) => [
      "dotnet",
      ["test", "UnitTests/WriteOff.UnitTests.csproj", "-c", "Release", "--no-build", "-nologo", "--filter", `Example=${id}`],
    ],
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

// The ids that `git log --format=%(trailers:key=Example,valueonly)` prints for
// the branch: each green commit carries its example's id, so a run that
// stopped resumes at the first example without one.
export function doneIds(trailers) {
  return new Set(
    String(trailers)
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => /^E\d+$/u.test(line)),
  );
}

export function newState({ issue, branch, examples, done }) {
  if (examples.length === 0) {
    throw new Error(`#${issue}'s spec has no "### E<n>: <name>" example under ## Examples`);
  }
  return {
    issue,
    branch,
    examples: examples.map(({ id, name }) => ({ id, name, done: done.has(id), test: "", attempts: [], blocked: "" })),
    pending: null,
  };
}

const ROLES = { test: "test writer", implement: "implementer" };

function triesOf(example, phase) {
  return example.attempts.filter((attempt) => attempt.phase === phase);
}

function failuresOf(tries) {
  return tries.map((attempt, index) => `try ${index + 1} on ${attempt.model}: ${attempt.detail}`).join("\n");
}

// The next turn: write the test of the first example not yet green, or make
// that test pass once it is red.
export function nextExample(state) {
  const example = state.examples.find(({ done }) => !done);
  if (!example) {
    return { state: "done" };
  }
  if (example.blocked) {
    return { state: "blocked", id: example.id, blocked: example.blocked };
  }
  const phase = example.test ? "implement" : "test";
  const tries = triesOf(example, phase);
  return {
    state: "run",
    phase,
    id: example.id,
    name: example.name,
    model: LADDER[tries.length],
    test: example.test,
    failures: failuresOf(tries),
  };
}

function blockedText(state, example, phase, attempts) {
  const last = attempts.at(-1);
  const where = `${example.id} (${example.name}) of #${state.issue}`;
  if (last.outcome === "blocked") {
    return `The ${ROLES[phase]} for ${where} stopped: ${last.detail}`;
  }
  const tried = triesOf({ attempts }, phase)
    .map((attempt) => `${MODEL_NAMES[attempt.model] ?? attempt.model}: ${attempt.detail}`)
    .join("; ");
  const goal = phase === "test" ? "write a test that fails before the change" : "make the test pass with every gate green";
  return `Both tries to ${goal} for ${where} failed. ${tried}`;
}

// `outcome` is the script's verdict on the turn: red (the test fails as it
// should; `test` is its commit), green (the example is done), wrong (this try
// failed) or blocked (the session said the example cannot be done as written).
export function recordTurn(state, { id, phase, model, outcome, detail, test = "" }) {
  const examples = state.examples.map((example) => {
    if (example.id !== id) {
      return example;
    }
    const attempts = [...example.attempts, { phase, model, outcome, detail }];
    if (outcome === "red") {
      return { ...example, test, attempts };
    }
    if (outcome === "green") {
      return { ...example, done: true, attempts };
    }
    const spent = outcome === "blocked" || triesOf({ attempts }, phase).length >= LADDER.length;
    return { ...example, attempts, blocked: spent ? blockedText(state, example, phase, attempts) : "" };
  });
  return { ...state, examples, pending: null };
}

// The turn a session is about to take, kept until its check records a
// verdict. A session that fails, or a check that throws, leaves it standing.
// `base` is the commit the turn started from: whatever the session did,
// committed or not, is judged and thrown away against it.
export const begin = (state, { id, phase, model, base }) => ({ ...state, pending: { id, phase, model, base } });

// A turn that never reached its verdict counts as a failed try, so a crashing
// session cannot loop on the same turn forever. The caller throws its
// leftovers away.
export function abandoned(state) {
  if (!state.pending) {
    return state;
  }
  const { id, phase, model } = state.pending;
  const detail = "the turn ended before its check recorded a verdict, so its changes were thrown away";
  return recordTurn(state, { id, phase, model, outcome: "wrong", detail });
}

// Compile errors that say only that a name the test uses does not exist yet:
// the test pins a type, member or signature the implementer still has to add.
export const MISSING_NAME = new Set(["CS0103", "CS0117", "CS0234", "CS0246", "CS1061", "CS1501", "CS1729", "CS7036"]);

export function compileErrors(output) {
  const codes = new Set();
  const lines = new Set();
  for (const line of String(output).split(/\r?\n/u)) {
    const code = /\berror (CS\d{4})\b/u.exec(line)?.[1];
    if (code) {
      codes.add(code);
      lines.add(line.trim());
    }
  }
  return { codes: [...codes], lines: [...lines] };
}

// dotnet test's summary line; a filter that matches nothing prints none.
export function testCounts(output) {
  const match = /Failed:\s*(\d+),\s*Passed:\s*(\d+),\s*Skipped:\s*(\d+),\s*Total:\s*(\d+)/u.exec(String(output));
  if (!match) {
    return { failed: 0, total: 0 };
  }
  return { failed: Number(match[1]), total: Number(match[4]) };
}

// The last part of a long output, which is where dotnet and Godot say what failed.
export function tail(text, size = 1500) {
  const trimmed = String(text).trim();
  return trimmed.length > size ? `...${trimmed.slice(-size)}` : trimmed;
}

const shown = (lines) => tail(lines.slice(0, 4).join("\n"), 800);

// The red verdict. `build` is the compile ({ok, output}); `unit` is the
// filtered run of the example's tagged tests, or null; `smoke` lists the
// example's smoke checks and those that failed, or null.
export function redVerdict({ build, unit, smoke }) {
  if (!build.ok) {
    const { codes, lines } = compileErrors(build.output);
    if (codes.length > 0 && codes.every((code) => MISSING_NAME.has(code))) {
      return { outcome: "red", detail: `does not compile yet, for names the code lacks: ${shown(lines)}` };
    }
    const why = lines.length > 0 ? shown(lines) : tail(build.output, 800);
    return { outcome: "wrong", detail: `the test does not compile, for a reason other than a missing name: ${why}` };
  }
  const total = (unit?.total ?? 0) + (smoke?.checks.length ?? 0);
  if (total === 0) {
    return { outcome: "wrong", detail: "the tagged tests ran nothing: no test matched the example's trait filter" };
  }
  const passing = (unit ? unit.total - unit.failed : 0) + (smoke ? smoke.checks.length - smoke.failing.length : 0);
  if (passing > 0) {
    return {
      outcome: "wrong",
      detail: `${passing} of the example's ${total} tests pass before any change, so they do not test what the example adds`,
    };
  }
  return { outcome: "red", detail: `${total} test(s) fail before the change` };
}

const under = (path, roots) => roots.some((root) => path.startsWith(root));

// Godot writes these beside a new script or asset on import; the gates make
// them, so either side may carry them.
export const isSidecar = (path) => /\.(uid|import)$/u.test(path);

// The test writer's changes outside the test folders.
export const outsideTests = (changed, roots) => changed.filter((path) => !under(path, roots));

// The implementer's changes inside them.
export const insideTests = (changed, roots) => changed.filter((path) => under(path, roots) && !isSidecar(path));

// `git diff --numstat` lines; binary files show "-" and count as no lines.
export function lineCounts(numstat, roots) {
  let added = 0;
  let removed = 0;
  for (const line of String(numstat).split(/\r?\n/u)) {
    const [plus, minus, path] = line.split("\t");
    if (path && !under(path, roots) && !isSidecar(path)) {
      added += Number(plus) || 0;
      removed += Number(minus) || 0;
    }
  }
  return { added, removed };
}

// A refactor stands only when it leaves the code no larger. Everything else
// it might be judged by (tests, gates) the caller checks first.
export function refactorVerdict({ added, removed }) {
  if (added > removed) {
    return { keep: false, detail: `the refactor added ${added} lines and removed ${removed}, so it is discarded` };
  }
  return { keep: true, detail: `the refactor removed ${removed - added} lines net` };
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

// The check of the turn a session just took: its verdict, what the verdict
// keeps or throws away, and the state it leaves.
import { readFileSync } from "node:fs";
import { git } from "./build-start.mjs";
import { capWriter, discard, readState, writeState } from "./tdd-files.mjs";
import { oneLine } from "./tdd-checks.mjs";
import { exec, RanOut } from "./tdd-gates.mjs";
import { builtCheck, greenCheck } from "./tdd-implementer.mjs";
import { refactorCheck } from "./tdd-refactorer.mjs";
import { coveredCheck, frameCheck, redCheck } from "./tdd-tester.mjs";
import { wrong } from "./tdd-verdict.mjs";
import { closeCapped, nextTurn, PROFILES, recordTurn } from "./tdd.mjs";

function profileOf(repository) {
  const profile = Object.hasOwn(PROFILES, repository) ? PROFILES[repository] : null;
  if (!profile) {
    throw new Error(`${repository} has no test-first profile in tdd.mjs`);
  }
  return profile;
}

// A session's declaration, or a stand-in when it ended without one: the
// checkout is judged the same either way. `result` names the file that holds
// the session's output, which the check node writes to the run's folder.
function declared(result) {
  // A missing file is the workflow's fault and fails loudly; only the
  // session's own text may be empty or broken.
  const text = readFileSync(result, "utf8");
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed.outcome === "string") {
      return parsed;
    }
  } catch {
    // An empty or broken declaration falls through to the stand-in.
  }
  return { outcome: "done", summary: "the session ended without declaring a result" };
}

function implementerVerdict(args) {
  const { state, said } = args;
  if (said.outcome === "handback") {
    return { outcome: "handback", detail: oneLine(said.summary, 900) };
  }
  return state.turn.frame ? builtCheck(args) : greenCheck(args);
}

function testerVerdict(args) {
  const { said } = args;
  if (said.outcome === "covered") {
    return coveredCheck(args);
  }
  return said.outcome === "frame" ? frameCheck(args) : redCheck(args);
}

function verdictOf(args) {
  const { turn, said } = args;
  if (turn.role === "refactor") {
    return refactorCheck(args);
  }
  if (said.outcome === "blocked") {
    return { outcome: "blocked", detail: oneLine(said.summary, 900) };
  }
  return turn.role === "implement" ? implementerVerdict(args) : testerVerdict(args);
}

// The turn's verdict. A command that ran out of time (RanOut) ends the turn at
// once as wrong, wherever in the check it ran, so a hung gate is never
// recorded again or counted.
function judged(args) {
  try {
    return verdictOf(args);
  } catch (error) {
    if (error instanceof RanOut) {
      return wrong(error.message);
    }
    throw error;
  }
}

// The turn the state has pending, which the check is for.
function waitingTurn(state) {
  const turn = nextTurn(state);
  if (turn.state !== "run" || state.pending?.role !== turn.role || state.pending?.id !== turn.id) {
    throw new Error(`no ${turn.id ?? ""} turn is waiting for its check: the examples are ${turn.state}`);
  }
  return turn;
}

function recordVerdict({ dir, repo }, state, verdict) {
  // A refactor turn that ends the example's last cycle closes it here, on
  // the pushed head the turn left.
  const recorded = closeCapped(recordTurn(state, verdict), capWriter(repo, dir));
  writeState(dir, recorded);
  if (verdict.outcome === "handback" || nextTurn(recorded).state === "blocked") {
    discard(repo, `origin/${state.branch}`);
  }
}

// Judges the turn the state has pending against `profile`, the
// repository's test-first commands, and returns the verdict. `run` runs each
// command (exec, unless a test says how each ends without running it).
export function checkTurn(args) {
  const { dir, repo, result, run = exec } = args;
  const state = readState(dir);
  const turn = waitingTurn(state);
  // A commit the session made, though its rules forbid one, becomes a change
  // in the tree again, so the checks below see all of its work.
  git(repo, ["reset", "-q", state.pending.base]);
  const verdict = judged({ ...args, run, state, turn, said: declared(result) });
  if (["wrong", "blocked", "handback"].includes(verdict.outcome)) {
    discard(repo, state.pending.base);
  }
  recordVerdict(args, state, verdict);
  return { id: turn.id, role: turn.role, outcome: verdict.outcome, detail: verdict.detail };
}

// The check node's command: the verdict of checkTurn against the repository's
// profile, as JSON.
export function checkCommand({ repository, ...args }) {
  const profile = profileOf(repository);
  return JSON.stringify(checkTurn({ ...args, repository, profile }));
}

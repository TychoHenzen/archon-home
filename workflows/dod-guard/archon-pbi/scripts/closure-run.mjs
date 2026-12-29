// The commands a queue runs through dod-guard's closure script: the Project
// snapshot, and for the merge queue alone the closure plan and its apply.
// queue.mjs and pick-queue.mjs read the snapshot through these.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dodGuardPath } from "../../archon-shared/scripts/dod-guard.mjs";
import { ghLimits } from "../../archon-shared/scripts/gh-budget.mjs";
import { outlastedSnapshotRetries } from "../../archon-shared/scripts/gh-read.mjs";
import { changedWhileRead } from "../../archon-shared/scripts/project-changed.mjs";
import { inTime, stoppedLate, timeoutFor } from "./deadline.mjs";
import { readEpics } from "./epic.mjs";
import { ghPulls } from "./open-pulls.mjs";
import { countedSnapshot } from "./snapshot.mjs";

const CLOSURE = dodGuardPath("skills", "complete-pr", "scripts", "closure.mjs");
const PIPED = { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] };
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

// What a failed command throws. closure.mjs writes one line to stderr that
// names the failed read, such as "closure snapshot failed: closure snapshot
// read failed: graphql repository.projectsV2: gh: HTTP 504". Its snapshot
// asks each read again after an HTTP 502, 503 or 504, a "TLS handshake
// timeout", an "unexpected EOF", an "error connecting to api.github.com" or
// "Something went wrong while executing your query" (dod-guard's
// snapshot-retry.mjs). A snapshot that still fails with one gave up on every
// try, and the error says so with that line. Every other failure, and every
// failure of the commands that read the saved snapshot or write, is
// execFileSync's own error, which carries the same line.
function failure(args, error) {
  const said = String(error.stderr).trim().split("\n")[0];
  const what = "the closure snapshot read the Project";
  const outlasted =
    args[0] === "snapshot" ? outlastedSnapshotRetries(error, what, said) : "";
  return outlasted ? new Error(outlasted, { cause: error }) : error;
}

// Runs one closure command and returns what it printed. A pick passes its
// `deadline` (deadline.mjs): no command starts after it, and one still
// running then is stopped and throws OutOfTime. A snapshot that read an
// incomplete item list read while the Project changed (project-changed.mjs).
// `run` is the tests' seam.
export function closure(args, run = execFileSync, deadline = null) {
  const timeout = timeoutFor(deadline);
  try {
    return run(process.execPath, [CLOSURE, ...args], { ...PIPED, timeout });
  } catch (error) {
    const changed = args[0] === "snapshot" ? changedWhileRead(error) : null;
    throw stoppedLate(error, deadline) ?? changed ?? failure(args, error);
  }
}

// The closure's own report goes to the run's log, not to the node's output.
function logged(args, run, deadline) {
  process.stderr.write(closure(args, run, deadline));
}

// A snapshot read is logged the same way, and its GitHub requests are counted
// (snapshot.mjs), so the run's reads file says what each fire spent.
function counted(args, run, deadline) {
  countedSnapshot(args, (read) => closure(read, run, deadline));
}

// The closes and Status repairs the closure plan holds for the snapshot at
// `taken`. The plan reads that file and writes nothing.
function planned(taken, run, deadline) {
  const plan = closure(["plan", `--snapshot=${taken}`], run, deadline);
  const { closes, statusRepairs } = JSON.parse(plan);
  return closes.length + statusRepairs.length;
}

// What a queue reads GitHub through: closure()'s runner for the closure
// commands, the API budget, the open epics, and an In Progress root's pull
// requests. The tests stand in for GitHub with reads of their own.
export const GITHUB = {
  run: execFileSync,
  limits: ghLimits,
  epics: readEpics,
  pulls: ghPulls,
};

// Takes the snapshot under `dir` (queue.mjs snapshot says who applies the
// plan). A pick's `deadline` bounds every read here, and a merge queue pick
// that runs out of time after its apply keeps what the apply did: the next
// tick reads GitHub again before it acts.
export function takeSnapshot(
  { queue, repository, dir, apply = true, deadline = null },
  { run, epics } = GITHUB,
) {
  inTime(deadline);
  mkdirSync(dir, { recursive: true });
  const taken = join(dir, "snapshot.json");
  const read = ["snapshot", `--repository=${repository}`, `--output=${taken}`];
  counted(read, run, deadline);
  if (queue === "merge" && apply && planned(taken, run, deadline) > 0) {
    logged(["apply", `--snapshot=${taken}`], run, deadline);
    counted(read, run, deadline);
  }
  const annotated = join(dir, "annotated.json");
  const notes = [`--snapshot=${taken}`, `--output=${annotated}`];
  logged(["annotate", ...notes], run, deadline);
  // The open epics go into the saved snapshot, so every later reader of it
  // (others.mjs, the ledger, the route step) classifies them the same way.
  inTime(deadline);
  const saved = { ...readJson(annotated), epics: epics(repository) };
  writeFileSync(annotated, `${JSON.stringify(saved, null, 2)}\n`);
  return saved;
}

// takeSnapshot's snapshot, and with `plan` set the `pending` closes and Status
// repairs its closure plan still holds, so that a snapshot a pick saves for
// the merge queue (pick-queue.mjs) says whether any are left to apply.
export function fullSnapshot(options, github = GITHUB) {
  const read = takeSnapshot(options, github);
  const taken = join(options.dir, "snapshot.json");
  const pending = options.plan ? planned(taken, github.run, options.deadline) : null;
  return { read, pending };
}

// A saved snapshot that patch.mjs changed, annotated again (annotate derives
// activeCheckpoint and trustedHeadSha from the comments the patch replaced)
// and, with `plan` set, with the closes its plan holds now. Both commands read
// the file they are given and nothing on GitHub, so this costs no request.
// The epics are the patch's own, as takeSnapshot reads them into the snapshot.
// It writes the files takeSnapshot does, which a run that found nothing drops
// when it reports (pbi-report.mjs).
export function reannotate(patched, { dir, plan = false, deadline = null }, { run } = GITHUB) {
  const taken = join(dir, "snapshot.json");
  const annotated = join(dir, "annotated.json");
  writeFileSync(taken, JSON.stringify(patched));
  logged(["annotate", `--snapshot=${taken}`, `--output=${annotated}`], run, deadline);
  const read = { ...readJson(annotated), epics: patched.epics };
  writeFileSync(annotated, `${JSON.stringify(read, null, 2)}\n`);
  return { read, pending: plan ? planned(annotated, run, deadline) : null };
}

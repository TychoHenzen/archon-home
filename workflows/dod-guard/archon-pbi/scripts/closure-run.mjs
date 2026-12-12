// The commands a queue runs through dod-guard's closure script: the Project
// snapshot, and for the merge queue alone the closure plan and its apply.
// queue.mjs reads the snapshot through these.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dodGuardPath } from "../../archon-shared/scripts/dod-guard.mjs";
import { ghLimits } from "../../archon-shared/scripts/gh-budget.mjs";
import {
  serverFailed,
  serverFailure,
} from "../../archon-shared/scripts/gh-read.mjs";
import { inTime, stoppedLate, timeoutFor } from "./deadline.mjs";
import { readEpics } from "./epic.mjs";
import { ghPulls } from "./ready.mjs";

const CLOSURE = dodGuardPath("skills", "complete-pr", "scripts", "closure.mjs");
const PIPED = { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] };
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

// What a failed command throws. closure.mjs then writes one line to stderr
// that names the failed read, such as "closure snapshot failed: closure
// snapshot read failed: graphql repository.projectsV2: gh: HTTP 504". Its
// snapshot asks each read again after a 502, 503 or 504 (dod-guard's
// snapshot-retry.mjs), so a snapshot that still fails with one gave up on
// GitHub's server, and the error says so with that line. Any other failure,
// and every failure of the commands that read the saved snapshot or write,
// is execFileSync's own error, which carries the same line.
function failure(args, error) {
  const status = args[0] === "snapshot" ? serverFailure(error) : "";
  if (!status) {
    return error;
  }
  const said = String(error.stderr).trim().split("\n")[0];
  const what = "the closure snapshot read the Project";
  return new Error(serverFailed(status, what, said), { cause: error });
}

// Runs one closure command and returns what it printed. A pick passes its
// `deadline` (deadline.mjs): no command starts after it, and one still
// running then is stopped and throws OutOfTime. `run` is the tests' seam.
export function closure(args, run = execFileSync, deadline = null) {
  const timeout = timeoutFor(deadline);
  try {
    return run(process.execPath, [CLOSURE, ...args], { ...PIPED, timeout });
  } catch (error) {
    throw stoppedLate(error, deadline) ?? failure(args, error);
  }
}

// The closure's own report goes to the run's log, not to the node's output.
function logged(args, run, deadline) {
  process.stderr.write(closure(args, run, deadline));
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
  const taken = join(dir, "snapshot.json");
  const read = ["snapshot", `--repository=${repository}`, `--output=${taken}`];
  logged(read, run, deadline);
  if (queue === "merge" && apply) {
    const plan = closure(["plan", `--snapshot=${taken}`], run, deadline);
    const { closes, statusRepairs } = JSON.parse(plan);
    if (closes.length + statusRepairs.length > 0) {
      logged(["apply", `--snapshot=${taken}`], run, deadline);
      logged(read, run, deadline);
    }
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

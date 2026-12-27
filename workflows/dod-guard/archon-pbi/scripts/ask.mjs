// Asking the repository owner. A queue that cannot move an issue on its own
// parks it with a question and starts a pbi-ask run, whose wait node holds the
// question in Archon's attention queue. The question waits in a run of its
// own because a paused queue run would still hold its queue (runs.mjs
// busyWith), and every other issue would wait behind it. parks.mjs holds the
// park comments, and answers.mjs the answers that come back.
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import process from "node:process";
import { archonJson, namedWorkflowCommands } from "../../archon-shared/scripts/archon.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { unaskedPark, waitingPark, waitPark } from "./parks.mjs";
import { oneLine } from "./route.mjs";
import { liveRuns, mainCheckout, printedReply, recentRuns, runsOf, statusRuns } from "./run-list.mjs";
import { LIVE } from "./runs.mjs";

const { parkIssue } = await importDodGuard("skills", "goal-sdlc", "scripts", "park.mjs");

// The lists of runs and the checkout a run's project is found from are in
// run-list.mjs, which loads no dod-guard (#267).
export { liveRuns, mainCheckout, recentRuns, runsOf, statusRuns };

// ASSUMPTION: the variables Archon sets for this run (its inputs, artifacts
// folder and id, loop state) must not reach the run it starts, which gets its own.
const RUN_VARS = new Set(["ARTIFACTS_DIR", "WORKFLOW_ID"]);
const ownVariable = ([key]) => !key.startsWith("INPUTS_") && !key.startsWith("LOOP_") && !RUN_VARS.has(key);
export const ownEnvironment = () => Object.fromEntries(Object.entries(process.env).filter(ownVariable));

const answerOf = (stdout, command) => archonJson(printedReply(stdout), ["workflow", command]);

// The id of the run `archon workflow run` started.
export function startedRun(stdout, pending) {
  const receipt = answerOf(stdout, "run");
  if (pending && receipt?.status === "pending" && receipt.receiptId) return pending(receipt.receiptId);
  const runId = receipt?.runId;
  if (typeof runId !== "string" || runId === "") {
    throw new Error(`archon started a run without naming it: ${stdout.trim()}`);
  }
  return runId;
}

// The status of one run, as `archon workflow get <id> --json` reports it.
export function statusOf(stdout) {
  return String(answerOf(stdout, "get")?.status ?? "");
}

// Starts a detached run of `workflow` in `folder` with `inputs`, each a
// `name=value` string, and returns its id. `extra` is more command-line
// options, such as the `--branch` a worker's worktree is built on.
export function startRun(workflow, inputs, folder, extra = [], run = spawnSync) {
  const options = { cwd: folder, env: ownEnvironment(), encoding: "utf8" };
  const invoke = (command, args) => run(command, args, options);
  const modern = namedWorkflowCommands(invoke);
  const target = modern
    ? ["--workflow", workflow, "--project", projectAt(invoke, folder), "--no-follow"]
    : [workflow, "--detach"];
  const args = ["workflow", "run", ...target, "--json", ...extra];
  const result = invoke("archon", [...args, ...inputs.flatMap((input) => ["--input", input])]);
  if (result.status !== 0) {
    const said = String(result.stderr || result.stdout || result.error?.message).trim();
    throw new Error(`archon would not start ${workflow}: ${said}`);
  }
  return startedRun(result.stdout, modern ? (id) => waitForRun(invoke, workflow, id) : undefined);
}

function projectAt(invoke, folder) {
  const key = (path) => process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
  const { projects } = archonJson(invoke, ["project", "list", "--json"]);
  const matches = projects.filter(({ path }) => typeof path === "string" && key(path) === key(folder));
  if (matches.length !== 1 || !matches[0].id) {
    throw new Error(`expected one registered Archon project for ${folder}, found ${matches.length}`);
  }
  return matches[0].id;
}

function waitForRun(invoke, workflow, receiptId) {
  for (;;) {
    const receipt = archonJson(invoke, ["trigger", "inspect", receiptId]);
    const binding = receipt.bindings?.[0];
    const disposition = binding?.disposition;
    if (disposition?.status === "admitted" && disposition.runId) return disposition.runId;
    if (disposition?.status === "queued" && disposition.requestId) return disposition.requestId;
    if (!binding || !["pending", "preparing"].includes(binding.status)) {
      const problem = binding?.refusal?.message ?? binding?.error ?? `receipt ${receiptId} named no run`;
      throw new Error(`archon would not start ${workflow}: ${problem}`);
    }
    sleep(POLL_MS);
  }
}

// Starts the question run and returns its id.
const launch = ({ repository, issue, question, folder }) =>
  startRun("pbi-ask", [`repository=${repository}`, `issue=${issue}`, `question=${question}`], folder);

function runStatus(folder, id) {
  const result = spawnSync("archon", ["workflow", "get", id, "--json"], { cwd: folder, encoding: "utf8" });
  if (result.status !== 0 && !result.stdout.trim()) {
    throw new Error(`archon workflow get failed: ${result.stderr.trim()}`);
  }
  return statusOf(result.stdout);
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const DEPS = {
  park: parkIssue,
  main: mainCheckout,
  runs: statusRuns,
  recent: recentRuns,
  get: runStatus,
  launch,
  now: Date.now,
  sleep,
};

// The project's live runs, read from Archon.
export const liveRunsIn = (folder, deps = DEPS) => liveRuns(deps.runs(folder), deps.recent(folder));

// ASSUMPTION: pbi-ask's first node only pins dod-guard, a fetch the queue
// that started it has just made, and hands the question on, so a minute is
// ample for a run Archon accepted to pause at its wait. Archon cancelled the
// questions it refused about ten seconds after they started.
const CONFIRM_MS = 60_000;
const POLL_MS = 3_000;

const liveAsk = (repository) => (run) =>
  run.workflow_name === "pbi-ask" && run.metadata?.inputs?.repository === repository && LIVE.has(run.status);

// The issues of `repository` that a live pbi-ask run asks about.
export function askedIssues(runs, repository) {
  return new Set(runs.filter(liveAsk(repository)).map((run) => Number(run.metadata?.inputs?.issue)));
}

// A question run that reached its wait, or that the owner already answered.
const ASKED_STATES = new Set(["paused", "completed"]);
// A question run Archon has not finished starting.
const STARTING_STATES = new Set(["pending", "running"]);

// Puts the question in Archon's attention queue, unless a live pbi-ask run
// already asks it, and confirms that it got there. `archon workflow run
// --detach` returns before Archon's own checks run: those cancelled questions
// on 2026-11-24 and 25 with nothing said, while each park told the owner to
// answer in Archon. So the confirm follows the run it started, by its id,
// until the run waits at its question or the owner has answered it. Throws
// when Archon ended the run any other way. A run still starting at the
// deadline counts as asked; the build queue's reask finds it if it stops later.
export function putQuestion({ repository, issue, question, cwd }, deps = DEPS) {
  const folder = deps.main(cwd);
  if (askedIssues(liveRunsIn(folder, deps), repository).has(Number(issue))) {
    return;
  }
  const id = deps.launch({ repository, issue, question, folder });
  const deadline = deps.now() + CONFIRM_MS;
  do {
    deps.sleep(POLL_MS);
    const status = deps.get(folder, id);
    if (ASKED_STATES.has(status)) {
      return;
    }
    if (!STARTING_STATES.has(status)) {
      const ended = `Archon ended the pbi-ask run for #${issue} (${status || "no status"})`;
      throw new Error(`${ended} before it reached its question`);
    }
  } while (deps.now() < deadline);
}

const parkWith = (deps, { repository, issue }, { blocked, unblocks_when: unblocksWhen }) =>
  deps.park({ action: "park", repository, issue, blocked, unblocksWhen });

// Holds the issue until `on` closes, asking no one. An issue parked before
// keeps that park, as askOwner leaves it.
export function holdUntil({ repository, issue, on, reason }, deps = DEPS) {
  return parkWith(deps, { repository, issue }, waitPark(on, reason));
}

// Parks the issue and puts the question to the owner. The park comes first:
// pbi-ask's answer node unparks, and a question answered before the park
// landed would leave the issue parked after its answer. When Archon will not
// take the question, the park asks it on the issue instead, so it does not
// send the owner to Archon, and the reason is the problem in the report. An
// issue parked before keeps that park.
export function askOwner({ repository, issue, question, cwd }, deps = DEPS) {
  const text = String(question ?? "").trim();
  const waiting = waitingPark(text);
  const parked = parkWith(deps, { repository, issue }, waiting);
  if (!parked.ok) {
    return { asked: false, parked: false, problem: `the question was not asked: ${parked.problem}` };
  }
  try {
    putQuestion({ repository, issue, question: text, cwd }, deps);
    return { asked: true, parked: true, problem: "" };
  } catch (error) {
    const problem = `the question went on the issue instead of to Archon: ${oneLine(error.message)}`;
    const ours = parked.parked.length === 1 && parked.parked[0].blocked === waiting.blocked;
    if (!ours) {
      return { asked: false, parked: true, problem };
    }
    const cleared = deps.park({ action: "unpark", repository, issue });
    const reparked = cleared.ok ? parkWith(deps, { repository, issue }, unaskedPark(text)) : cleared;
    const problems = [problem, reparked.problem ?? ""].filter(Boolean).join("; ");
    return { asked: false, parked: reparked.ok, problem: problems };
  }
}

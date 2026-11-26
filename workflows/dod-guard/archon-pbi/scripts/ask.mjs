// Asking the repository owner. A queue that cannot move an issue on its own
// parks it with a question and starts a pbi-ask run, whose wait node holds the
// question in Archon's attention queue. The question waits in a run of its
// own because a paused queue run would still hold its queue (queue.mjs
// busyWith), and every other issue would wait behind it.
//
// The answer comes back as an issue comment with a marker. The next step's
// route hands a pending answer to its stage as the step's note, and settle
// marks it used once that step is recorded, so no later step follows it again.

import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import process from "node:process";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { clipped } from "./resolve.mjs";
import { oneLine } from "./route.mjs";

const { parkIssue } = await importDodGuard("skills", "goal-sdlc", "scripts", "park.mjs");

const PENDING = "<!-- pbi-answer state=pending -->";
const USED = "<!-- pbi-answer state=used -->";
const ASKED = "**The workflow asked:**";
const ANSWERED = "**The owner answered:**";
const LIVE = new Set(["running", "pending", "paused"]);

// The replies a question the workflow's own code writes offers. Any reply
// releases the issue, and the next step on it follows the reply as its
// direction.
const REPLIES = [
  '(a) Reply "retry", and the workflow tries the issue again.',
  '(b) Fix what stopped it, then reply "done".',
  "(c) Reply with how the workflow should go on instead.",
].join("\n");

// A stage's words in a question the code writes are cut shorter than the
// resolver's fallback quotes them: they come with no choices of their own.
const REPORT_LIMIT = 300;

// What the owner is asked when the workflow's own code stopped on an issue
// and no resolver ran: a run that failed or used every step while it held its
// root, or a refinement quick-pbi could not finish. `stopped` is the
// workflow's own sentence and names the issue. `report` and `unblock` are a
// stage's words, quoted under their own labels and cut short, never presented
// as the workflow speaking. Each part is its own paragraph in Archon.
export function stopQuestion({ stopped, report = "", unblock = "" }) {
  const quote = (label, text) => {
    const words = clipped(oneLine(text), REPORT_LIMIT);
    return words ? `${label}: ${words}` : "";
  };
  return [
    oneLine(stopped),
    quote("What the stage reported, in its own words", report),
    quote("What it said would let it go on", unblock),
    REPLIES,
  ]
    .filter(Boolean)
    .join("\n\n");
}

// How a park that holds the issue until another one closes opens. No
// question goes with it: reask.mjs reads the issue back and releases the park
// once that issue is closed.
const AWAITED = /^The workflow waits for ((?:[\w.-]+\/[\w.-]+)?#\d+) to close: /u;

// The park for the resolver's wait. `on` is issueRef's form, `#N` or
// `owner/name#N`.
export function waitPark(on, reason) {
  return {
    blocked: `The workflow waits for ${on} to close: ${oneLine(reason, "the resolver gave no reason")}`,
    unblocks_when:
      `${on} closes. The build queue's next run then releases this issue, and its queue picks it up again. ` +
      "No question is asked. Deleting this comment by hand releases the issue sooner.",
  };
}

// The issue a wait park waits for and why, or null for any other park.
export function awaitedOf(blocked) {
  const match = AWAITED.exec(blocked);
  return match ? { on: match[1], reason: blocked.slice(match[0].length) } : null;
}

// The repository and number a waited-for issue reference names.
export function refTarget(ref, repository) {
  const match = /^(?:([\w.-]+\/[\w.-]+))?#(\d+)$/u.exec(ref);
  if (!match) {
    throw new Error(`${ref} is not an issue reference`);
  }
  return { repository: match[1] ?? repository, number: Number(match[2]) };
}

// How a park that waits on Archon opens. reask.mjs reads the question back
// from it.
export const WAITING = "The workflow is waiting for your answer to this question: ";

// The park that holds the issue while its question waits in Archon.
export function waitingPark(question) {
  return {
    blocked: `${WAITING}${oneLine(question)}`,
    unblocks_when:
      "Someone answers the question in Archon (run `archon workflow attention`, or open the Archon web console). " +
      "The answer is posted on this issue, this comment is deleted for you, and the queue picks the issue up again. " +
      "Deleting this comment by hand releases the issue without an answer.",
  };
}

// How a park that asks on the issue itself ends. reask.mjs reads its
// question back as the park's first line.
export const UNASKED =
  "Someone answers the question in a comment on this issue, then deletes this comment, " +
  "and the queue picks the issue up again.";

// The park when Archon would not take the question: the issue itself asks it.
export function unaskedPark(question) {
  return { blocked: oneLine(question), unblocks_when: UNASKED };
}

export function answerBody(question, answer) {
  const text = String(answer ?? "").trim() || "(no answer: the owner released the issue without one)";
  return `## Answer from the owner\n\n${ASKED} ${oneLine(question)}\n\n${ANSWERED} ${text}\n\n${PENDING}\n`;
}

function between(body, start, end) {
  const from = body.indexOf(start);
  const to = body.indexOf(end, from + start.length);
  return from === -1 || to === -1 ? "" : body.slice(from + start.length, to);
}

// The newest answer `login` posted that no step has followed yet, as the note
// its stage reads. `comments` is the issue's comment list, oldest first.
export function pendingAnswer(comments, login) {
  const last = comments.filter((comment) => comment.login === login && comment.body.includes(PENDING)).at(-1);
  if (!last) {
    return null;
  }
  const asked = oneLine(between(last.body, ASKED, ANSWERED));
  const answered = oneLine(between(last.body, ANSWERED, PENDING));
  return { id: last.id, note: `The workflow asked the owner: ${asked} The owner answered: ${answered}` };
}

export const usedBody = (body) => body.replace(PENDING, USED);

function gh(args, input) {
  const result = spawnSync("gh", args, { encoding: "utf8", input });
  if (result.status !== 0) {
    throw new Error(`gh ${args.slice(0, 3).join(" ")} failed: ${(result.stderr || result.stdout).trim()}`);
  }
  return result.stdout;
}

export function readAnswer(repository, issue) {
  const login = gh(["api", "user", "--jq", ".login"]).trim();
  const comments = gh([
    "api",
    "--paginate",
    `repos/${repository}/issues/${issue}/comments?per_page=100`,
    "--jq",
    ".[] | {id, body, login: .user.login}",
  ])
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line));
  return pendingAnswer(comments, login);
}

export function markUsed(repository, id) {
  const { body } = JSON.parse(gh(["api", `repos/${repository}/issues/comments/${id}`]));
  gh(["api", "--method", "PATCH", `repos/${repository}/issues/comments/${id}`, "-f", `body=${usedBody(body)}`]);
}

export function postComment(repository, issue, body) {
  gh(["api", "--method", "POST", `repos/${repository}/issues/${issue}/comments`, "-f", `body=${body}`]);
}

export function postAnswer(repository, issue, question, answer) {
  postComment(repository, issue, answerBody(question, answer));
}

// Whether the issue or pull request `ref` names is still open. GitHub serves
// a pull request as an issue too, closed once it merges.
export function issueOpen(repository, ref) {
  const target = refTarget(ref, repository);
  return gh(["api", `repos/${target.repository}/issues/${target.number}`, "--jq", ".state"]).trim() === "open";
}

// Archon resolves a run's project from its folder. A queue run works in a
// worktree that a later cleanup removes, and the question may wait for days,
// so pbi-ask starts in the checkout the worktree belongs to.
export function mainCheckout(cwd) {
  const result = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`${cwd} is not inside a git checkout: ${result.stderr.trim()}`);
  }
  return dirname(result.stdout.trim());
}

// ASSUMPTION: the variables Archon sets for this run (its inputs, artifacts
// folder and id, loop state) must not reach the run it starts, which gets its own.
const RUN_VARS = new Set(["ARTIFACTS_DIR", "WORKFLOW_ID"]);
const ownVariable = ([key]) => !key.startsWith("INPUTS_") && !key.startsWith("LOOP_") && !RUN_VARS.has(key);

// Archon's --json mode can report a failed command as {"ok": false} with exit
// 0, so every JSON answer is checked before it is read.
function answerOf(stdout, command) {
  const parsed = JSON.parse(stdout);
  if (parsed?.ok === false) {
    throw new Error(`archon workflow ${command} failed: ${parsed.error ?? "ok: false"}`);
  }
  return parsed;
}

// The id of the run `archon workflow run --detach --json` started.
export function startedRun(stdout) {
  const { runId } = answerOf(stdout, "run");
  if (typeof runId !== "string" || runId === "") {
    throw new Error(`archon started pbi-ask without naming its run: ${stdout.trim()}`);
  }
  return runId;
}

// The status of one run, as `archon workflow get <id> --json` reports it.
export function statusOf(stdout) {
  return String(answerOf(stdout, "get").status ?? "");
}

// Starts the question run and returns its id.
function launch({ repository, issue, question, folder }) {
  const args = ["workflow", "run", "pbi-ask", "--detach", "--json"];
  const inputs = [`repository=${repository}`, `issue=${issue}`, `question=${question}`];
  const env = Object.fromEntries(Object.entries(process.env).filter(ownVariable));
  const result = spawnSync("archon", [...args, ...inputs.flatMap((input) => ["--input", input])], {
    cwd: folder,
    env,
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(`archon would not start pbi-ask: ${(result.stderr || result.stdout).trim()}`);
  }
  return startedRun(result.stdout);
}

function runStatus(folder, id) {
  const result = spawnSync("archon", ["workflow", "get", id, "--json"], { cwd: folder, encoding: "utf8" });
  if (result.status !== 0 && !result.stdout.trim()) {
    throw new Error(`archon workflow get failed: ${result.stderr.trim()}`);
  }
  return statusOf(result.stdout);
}


// A failed listing would otherwise read as no runs, and so as no question
// asked.
export function runsOf(stdout) {
  return answerOf(stdout, "listing").runs ?? [];
}

function archonRuns(folder, args) {
  const result = spawnSync("archon", ["workflow", ...args, "--json"], { cwd: folder, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`archon workflow ${args[0]} failed: ${result.stderr.trim()}`);
  }
  return runsOf(result.stdout);
}

// The project's running and paused runs. It leaves out a pending run.
export const statusRuns = (folder) => archonRuns(folder, ["status"]);

// The project's latest runs, ended ones too, newest first.
export const recentRuns = (folder) => archonRuns(folder, ["runs", "--limit", "50"]);

// Every live run: `workflow status` has no limit but leaves out pending runs,
// which a detached launch starts as. A pending run is seconds old, so the
// latest runs list it; a question paused for days may have dropped out of
// them, so neither listing alone will do.
export function liveRuns(listed, recent) {
  const live = new Map(listed.map((run) => [run.id, run]));
  for (const run of recent) {
    if (LIVE.has(run.status) && !live.has(run.id)) {
      live.set(run.id, run);
    }
  }
  return [...live.values()];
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

// ASSUMPTION: pbi-ask's first node only hands the question on, so a minute is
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
      throw new Error(`Archon ended the pbi-ask run for #${issue} (${status || "no status"}) before it reached its question`);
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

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
import { ghCalls } from "../../archon-shared/scripts/gh-read.mjs";
import { oneLine } from "./route.mjs";

const { parkIssue } = await importDodGuard("skills", "goal-sdlc", "scripts", "park.mjs");
const { recordPrefix, trustedRecords } = await importDodGuard("lib", "comment-record.mjs");

const PENDING = "<!-- pbi-answer state=pending -->";
const USED = "<!-- pbi-answer state=used -->";
const ASKED = "**The workflow asked:**";
const ANSWERED = "**The owner answered:**";
const LIVE = new Set(["running", "pending", "paused"]);

// A hold comment is read on a phone, so it quotes a stage's report only up
// to this many characters, cut at a word. The run's log keeps the whole of it.
export const HOLD_LIMIT = 300;
export function clipped(text, limit = HOLD_LIMIT) {
  if (text.length <= limit) {
    return text;
  }
  const cut = text.slice(0, limit);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : limit)} ... (the run's log has the rest)`;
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

// How the workflow's own holds open. A hold asks no one: the owner wants
// one review, one fix pass and a merge, and decided on 2026-11-27 that no
// stop the workflow itself cannot remove is worth a question. The build
// queue's reask releases a HELD park once, with a RETRIED note, so the next
// run tries the root again. A root held after that gets a STUCK park, which
// stays until someone deletes it.
export const HELD = "The workflow held this issue without asking anyone and tries it again on the next run: ";
export const STUCK = "The workflow stopped trying this issue after it stopped twice: ";
export const RETRIED = "<!-- pbi-hold retried -->";

export function heldPark(reason) {
  return {
    blocked: `${HELD}${clipped(oneLine(reason, "the stop gave no reason"))}`,
    unblocks_when:
      "The build queue's next run releases it once, and its queue tries it again. No question is asked. " +
      "Deleting this comment by hand releases it sooner.",
  };
}

export function stuckPark(reason) {
  return {
    blocked: `${STUCK}${clipped(oneLine(reason, "the stop gave no reason"))}`,
    unblocks_when:
      "Someone removes what stopped it and deletes this comment. Its queue then picks it up again. No question is asked.",
  };
}

// The reason a workflow hold gives, and whether it is the last one, or null
// for any other park.
export function holdOf(blocked) {
  if (blocked.startsWith(HELD)) {
    return { stuck: false, reason: blocked.slice(HELD.length) };
  }
  return blocked.startsWith(STUCK) ? { stuck: true, reason: blocked.slice(STUCK.length) } : null;
}

// A hold comment quotes only the start of a long reason, and the reason is
// what the resolver said the next run should try. So holdIssue posts the
// whole of it in a comment of its own, and reask carries all of it into the
// retry note when it releases the hold. The hold comment stays as short as
// it was.
const ADVICE = Object.freeze({ heading: "## Why the workflow held this issue", marker: "<!-- pbi-hold advice -->" });
const ADVICE_INTRO = "The hold comment quotes only the start of this. The next run that tries this issue reads all of it.";

export function adviceBody(reason) {
  return [recordPrefix(ADVICE), ADVICE_INTRO, oneLine(reason)].join("\n\n") + "\n";
}

// The whole reason of the hold whose park comment is `parkId`, from the
// newest advice comment a trusted author posted after that park, or null.
// `comments` is the issue's comment list, oldest first.
export function adviceAfter(comments, parkId) {
  const advice = trustedRecords(comments, ADVICE)
    .filter(({ commentId }) => Number(commentId) > Number(parkId))
    .at(-1);
  if (!advice) {
    return null;
  }
  const text = advice.body.slice(recordPrefix(ADVICE).length).trim();
  return { id: advice.commentId, reason: oneLine(text.startsWith(ADVICE_INTRO) ? text.slice(ADVICE_INTRO.length) : text) };
}

// The note reask posts when it releases a hold, so the issue keeps why it
// was held and the next hold knows the one retry is spent.
export function retryNote(reason) {
  return [
    "## Trying again",
    "The workflow held this issue once and now tries it again. If it stops again, it stays held, and still asks no one.",
    `It was held because: ${oneLine(reason, "not stated")}`,
    RETRIED,
  ].join("\n\n") + "\n";
}

// ASSUMPTION: the answer comment quotes the question so the next stage reads
// both together; 600 characters keeps a question's point, while the owner's
// answer, which is theirs, is never cut.
const QUESTION_SHOWN = 600;

const shownQuestion = (question) => clipped(oneLine(question), QUESTION_SHOWN);

export function answerBody(question, answer) {
  const text = String(answer ?? "").trim() || "(no answer: the owner released the issue without one)";
  return `## Answer from the owner\n\n${ASKED} ${shownQuestion(question)}\n\n${ANSWERED} ${text}\n\n${PENDING}\n`;
}

function between(body, start, end) {
  const from = body.indexOf(start);
  const to = body.indexOf(end, from + start.length);
  return from === -1 || to === -1 ? "" : body.slice(from + start.length, to);
}

// The question an answer comment quotes, or null for any other comment.
export function askedIn(body) {
  const text = String(body ?? "");
  return text.includes(ASKED) && text.includes(ANSWERED) ? oneLine(between(text, ASKED, ANSWERED)) : null;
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

// gh for this file's reads and writes. A read is asked again after a failure
// that passes on its own, and a write runs once (gh-read.mjs tells them
// apart). A failed call's error keeps gh's stderr, which isNotFound reads.
// `seams` are the tests'.
export const askGh = (seams = {}) =>
  ghCalls({ ...seams, failure: (args, said) => `gh ${args.slice(0, 3).join(" ")} failed: ${said}` });

const gh = askGh();

// `run` is gh as askGh makes it; tests pass their own.
export function readAnswer(repository, issue, run = gh) {
  const login = run(["api", "user", "--jq", ".login"]).trim();
  const comments = run([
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

// Whether reask already released a hold on the issue once.
export function wasRetried(repository, issue) {
  const bodies = gh(["api", "--paginate", `repos/${repository}/issues/${issue}/comments?per_page=100`, "--jq", ".[].body"]);
  return bodies.includes(RETRIED);
}

export function postComment(repository, issue, body) {
  gh(["api", "--method", "POST", `repos/${repository}/issues/${issue}/comments`, "-f", `body=${body}`]);
}

export function deleteComment(repository, id) {
  gh(["api", "--method", "DELETE", `repos/${repository}/issues/comments/${id}`]);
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
    throw new Error(`archon started a run without naming it: ${stdout.trim()}`);
  }
  return runId;
}

// The status of one run, as `archon workflow get <id> --json` reports it.
export function statusOf(stdout) {
  return String(answerOf(stdout, "get").status ?? "");
}

// Starts a detached run of `workflow` in `folder` with `inputs`, each a
// `name=value` string, and returns its id.
export function startRun(workflow, inputs, folder) {
  const args = ["workflow", "run", workflow, "--detach", "--json"];
  const env = Object.fromEntries(Object.entries(process.env).filter(ownVariable));
  const result = spawnSync("archon", [...args, ...inputs.flatMap((input) => ["--input", input])], {
    cwd: folder,
    env,
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(`archon would not start ${workflow}: ${(result.stderr || result.stdout).trim()}`);
  }
  return startedRun(result.stdout);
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
  retried: wasRetried,
  note: postComment,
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

// Holds the issue for the next run, asking no one: a HELD park the first
// time, a STUCK park once reask has released one before. ASSUMPTION: a
// failed read of the issue's comments counts as no retry yet, so the worst
// case is one more retry, never a question. When the hold comment cuts the
// reason short, the whole of it goes in a comment of its own (adviceBody).
// An issue parked before keeps that park and gets no such comment, since
// the reason is not that park's. A failed post still leaves the issue held.
export function holdIssue({ repository, issue, reason }, deps = DEPS) {
  let retried = false;
  try {
    retried = deps.retried(repository, issue);
  } catch {
    retried = false;
  }
  const park = retried ? stuckPark(reason) : heldPark(reason);
  const held = parkWith(deps, { repository, issue }, park);
  const whole = oneLine(reason, "the stop gave no reason");
  const ours = held.ok && held.parked?.length === 1 && held.parked[0].blocked === park.blocked;
  if (!ours || clipped(whole) === whole) {
    return held;
  }
  try {
    deps.note(repository, issue, adviceBody(whole));
    return held;
  } catch (error) {
    return { ...held, problem: `held, but the whole reason was not posted beside the hold: ${oneLine(error.message)}` };
  }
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

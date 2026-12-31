// pbi-follow-up-queue's apply node: carries out what the judging session
// decided. It checks every verdict first (verdicts.mjs), then, for each
// follow-up:
//
// - shown (E4): comments with the command and the output that shows the
//   result, closes the issue as completed and sets it Done on the Project;
// - missed (E5), or not yet shown after `askAfterDays` days (design decision
//   4): asks the owner, in a question that quotes the line and the output,
//   and leaves a record so no later run asks again;
// - not yet shown, inside the days: writes nothing, and the next day's run
//   checks again.
import process from "node:process";
import { askOwner } from "../../archon-pbi/scripts/ask.mjs";
import { followUpOf, referenceOf } from "../../archon-pbi/scripts/result-follow-up.mjs";
import { listComments, postComment, runProcess } from "../../archon-pbi/scripts/discoveries.mjs";
import { ghJson, inStatus, linkedProject, replyLine } from "../../archon-shared/scripts/backlog.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { checkVerdicts } from "./verdicts.mjs";
import { appliedPath, writeJson } from "./run-files.mjs";
import { readVerdictInputs } from "./verdict-files.mjs";
import { ASKED, askedComment, oneLine, question, SHOWN, shownComment } from "./texts.mjs";

const { trustedRecords } = await importDodGuard("lib", "comment-record.mjs");
const { parkedRecords } = await importDodGuard("lib", "parked-record.mjs");

// What a verdict does to its follow-up: "close", "ask" (with why it asks:
// "missed" or "overdue"), or "wait".
export function actionOf(followUp, { verdict }, askAfterDays) {
  if (verdict === "shown") {
    return { kind: "close" };
  }
  if (verdict === "missed") {
    return { kind: "ask", why: "missed" };
  }
  return followUp.days >= askAfterDays ? { kind: "ask", why: "overdue" } : { kind: "wait" };
}

function call(run, args, what) {
  const reply = run("gh", args);
  if (reply.status !== 0) {
    throw new Error(`${what} failed: ${replyLine(reply)}`);
  }
}

// A Project write that fails leaves the close standing: the issue is closed
// either way, and the problem says what a person should finish.
function setDone(run, { repository, issue }) {
  try {
    inStatus(run, { repository, issue, project: linkedProject(run, repository), name: "Done" });
    return "";
  } catch (error) {
    return `#${issue} was not set to Done on its Project: ${oneLine(error.message)}`;
  }
}

const hasRecord = (run, repository, issue, kind) =>
  trustedRecords(listComments(run, repository, issue), kind).length > 0;

function closeOne(run, { repository, issue, text, scratch }) {
  if (!hasRecord(run, repository, issue, SHOWN)) {
    postComment(run, { repository, issue, body: text, scratch });
  }
  const close = ["api", "--method", "PATCH", `repos/${repository}/issues/${issue}`];
  call(run, [...close, "-f", "state=closed", "-f", "state_reason=completed"], `closing #${issue}`);
  return setDone(run, { repository, issue });
}

// The question goes first: it parks the issue, so a run that stops before the
// record lands finds the park next time and asks nothing twice. An issue the
// owner could not be asked about gets no record, so the next run asks again.
function askOne(run, { repository, issue, ask, cwd, texts, scratch }) {
  const result = ask({ repository, issue, question: texts.question, cwd });
  if (!result.asked && !result.parked) {
    return { recorded: false, problem: result.problem };
  }
  // The question is out by now, so a record that cannot be posted is a problem
  // to report and not a reason to say nobody was asked.
  try {
    if (!hasRecord(run, repository, issue, ASKED)) {
      postComment(run, { repository, issue, body: texts.comment, scratch });
    }
  } catch (error) {
    const problem = `the owner was asked, but the record was not posted: ${oneLine(error.message)}`;
    return { recorded: false, problem: [result.problem, problem].filter(Boolean).join("; ") };
  }
  return { recorded: true, problem: result.problem };
}

// A measurement can outlive the issue or its request. Recheck exact live state
// and the measured line before taking any action on a recorded verdict.
function staleReason(run, repository, followUp) {
  const { issue } = followUp;
  const current = ghJson(run, ["issue", "view", String(issue), "--repo", repository, "--json", "state,body"],
    `reading current follow-up #${issue}`);
  if (current.state === "CLOSED") return `#${issue}: already closed; skipped stale verdict`;
  if (current.state !== "OPEN") throw new Error("current follow-up state is unreadable");
  const spec = followUpOf(current.body);
  if (!spec || spec.line !== followUp.line || referenceOf(spec.follows) !== followUp.follows) {
    return `#${issue}: measured result changed; skipped stale verdict`;
  }
  const comments = listComments(run, repository, issue);
  if (trustedRecords(comments, ASKED).length || parkedRecords(comments).length) {
    return `#${issue}: now waits for the owner; skipped stale verdict`;
  }
  return "";
}

// What one follow-up's verdict did, as the one list of `written` it joins and
// the problem to report with it, if any.
function applyOne(run, { repository, queue, ran, scratch, ask, cwd, date, followUp, verdict }) {
  const { issue } = followUp;
  const stale = staleReason(run, repository, followUp);
  if (stale) return { problem: stale };
  const action = actionOf(followUp, verdict, queue.askAfterDays);
  const common = { followUp, ran: ran.get(issue), verdict, date, base: queue.base };
  if (action.kind === "close") {
    const problem = closeOne(run, { repository, issue, text: shownComment(common), scratch });
    return { closed: { issue, follows: followUp.follows }, problem };
  }
  if (action.kind === "ask") {
    const detail = { ...common, why: action.why, days: followUp.days };
    const texts = { question: question({ issue, ...detail }), comment: askedComment(detail) };
    const { recorded, problem } = askOne(run, { repository, issue, ask, cwd, texts, scratch });
    return { asked: { issue, why: action.why, recorded }, problem: problem ? `#${issue}: ${problem}` : "" };
  }
  return { waiting: { issue, reason: oneLine(verdict.reason) }, problem: "" };
}

// applyOne, or the problem that stopped it. One follow-up's failed call must
// not cost the others their writes, nor the report what was written: a run
// with no applied.json says "nothing was applied" (check-report.mjs). What the
// failed follow-up already wrote stands, and the next run finishes the rest.
function tryOne(run, args) {
  try {
    return applyOne(run, args);
  } catch (error) {
    return { problem: `#${args.followUp.issue}: ${oneLine(error.message)}` };
  }
}

// Every check runs before the first write. `ran` and `outputs` are maps from
// issue number to what execute.mjs wrote. `ask`, `cwd`, `now` and `base` are
// the worker's: the question seam, its worktree, the time and the commit its
// commands ran at.
export function applyVerdicts(
  run,
  { repository, queue, ran, outputs, verdicts, runId, scratch, ask = askOwner, cwd = process.cwd(), now = Date.now() },
) {
  const problems = checkVerdicts(queue, { ran, outputs }, verdicts);
  if (problems.length > 0) {
    throw new Error(`nothing was written: ${problems.join("; ")}`);
  }
  const env = { repository, queue, ran, scratch, ask, cwd, date: new Date(now).toISOString().slice(0, 10) };
  const written = { closed: [], asked: [], waiting: [], problems: [] };
  for (const followUp of queue.followUps) {
    const verdict = verdicts.find((entry) => entry.issue === followUp.issue);
    const { problem, ...done } = tryOne(run, { ...env, followUp, verdict });
    for (const [list, entry] of Object.entries(done)) {
      written[list].push(entry);
    }
    written.problems.push(...(problem ? [problem] : []));
  }
  return { ...written, runId };
}


function summaryOf({ closed, asked, waiting }) {
  const parts = [
    closed.length > 0 ? `closed ${closed.map(({ issue }) => `#${issue}`).join(", ")}` : "",
    asked.length > 0 ? `asked the owner about ${asked.map(({ issue }) => `#${issue}`).join(", ")}` : "",
    waiting.length > 0 ? `left ${waiting.map(({ issue }) => `#${issue}`).join(", ")} for the next day` : "",
  ].filter(Boolean);
  return parts.length > 0 ? parts.join("; ") : "nothing to write";
}

export function applyCommand({ repository, dir }) {
  const evidence = readVerdictInputs(dir);
  const runId = process.env.WORKFLOW_ID ?? "unknown";
  const written = applyVerdicts(runProcess, {
    repository,
    ...evidence,
    runId,
    scratch: dir,
  });
  const applied = { ...written, summary: summaryOf(written) };
  writeJson(appliedPath(dir), applied);
  return JSON.stringify(applied);
}

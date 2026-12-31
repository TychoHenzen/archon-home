// Check all verdicts before any writes; re-read live issue before each action.
import process from "node:process";
import { askOwner } from "../../archon-pbi/scripts/ask.mjs";
import { runProcess } from "../../archon-pbi/scripts/discoveries.mjs";
import { checkVerdicts } from "./verdicts.mjs";
import { appliedPath, writeJson } from "./run-files.mjs";
import { readVerdictInputs } from "./verdict-files.mjs";
import { askedComment, oneLine, question, shownComment } from "./texts.mjs";
import { askOne, closeOne } from "./apply-actions.mjs";
import { staleReason } from "./apply-stale.mjs";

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

// Every check runs before the first write.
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

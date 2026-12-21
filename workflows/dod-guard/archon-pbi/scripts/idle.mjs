// The alert for a build queue that keeps holding ready work back. The build
// queue starts no Todo root while a root is in flight (route-next.mjs startable),
// and nothing in that rule proves the hold can end. The merge gate holds
// Todo roots back too, but it opens when the merge queue merges a root, and
// ledger.mjs reports a merge queue that cannot run, so it raises no alert.
// The in-flight hold wedged three times: behind a root whose own blocker
// could not start, behind one the refine queue could not reach, and on
// 2026-12-06 behind two closed dod-guard issues, where nine ready Todo roots
// waited 15 hours until the owner noticed. Each cause got its own fix. This
// catches the next one whatever causes it: once every build tick for
// ALERT_AFTER_MS has held ready Todo roots back, the tick starts a
// pbi-queue-alert run, which waits in Archon's attention queue until the
// owner has seen it. It releases nothing: the hold is there so that new work
// never buries half-built work, and only the owner can tell which this is.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { holdOf } from "./parks.mjs";
import { liveRuns, mainCheckout, recentRuns, startRun, statusRuns } from "./ask.mjs";
import { planOfPark } from "./reask.mjs";

export const ALERT_WORKFLOW = "pbi-queue-alert";
const HOUR = 3600 * 1000;
// ASSUMPTION: an in-flight hold that ends on its own ends within two hours,
// which is four build ticks at the queues' 30 minutes. A root in flight that
// waits for the owner's answer holds longer and raises this too; its
// question is in the attention queue beside the alert, and the alert's
// reason names it.
export const ALERT_AFTER_MS = 2 * HOUR;
const LIVE = new Set(["running", "pending", "paused"]);
// A pick that says nothing about the queue's work: a pick-only run that
// named a root, and a tick another live run or a short API budget kept out.
const SILENT = new Set(["preview", "busy"]);

// ASSUMPTION: a queue run writes pick.json to <output_root>/artifacts/runs/<id>/pbi/
// (pbi-pick.mjs pickCommand), which is where Archon puts $ARTIFACTS_DIR.
export function pickOf(run) {
  const path = run.output_root ? join(run.output_root, "artifacts", "runs", run.id, "pbi", "pick.json") : "";
  try {
    return path && existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
  } catch {
    return null;
  }
}

const heldBack = (pick) => pick?.state === "idle" && pick.waiting > 0;

// The pick of a run of `workflow` that is over and has a say on whether work
// was held back, or null.
function sayOf(run, workflow, read) {
  if (run.workflow_name !== workflow || LIVE.has(run.status)) {
    return null;
  }
  const pick = read(run);
  return pick && !SILENT.has(pick.state) ? pick : null;
}

// When the unbroken row of `workflow` runs that held ready work back began:
// the pick of the oldest one, or null when the newest run that says
// anything did not hold work back. `runs` is newest first and `read` gives a
// run's pick.json, which holds the run's one pick. A live run has no say,
// since it is this tick. A run that failed or was cancelled counts by the
// pick it saved: one that took a root and failed in a later step still
// started work, and one that saved no pick is passed over. The row starts at
// the oldest run's pick (`at`), and a pick.json from before picks were timed
// counts from the run's start.
export function heldBackSince(runs, workflow, read = pickOf) {
  let since = null;
  for (const run of runs) {
    const pick = sayOf(run, workflow, read);
    if (!pick) {
      continue;
    }
    if (!heldBack(pick)) {
      break;
    }
    since = pick.at ?? run.started_at;
    // A run started before #85 took roots until a pick found none, so its
    // pick.json is its last pick. One that held work back after roots it
    // took (`earlier`) worked until that pick, and the row starts there.
    if (pick.earlier?.length > 0) {
      break;
    }
  }
  return since;
}

// Whether the owner has this alert already: a pbi-queue-alert run for the
// queue is still waiting to be seen, or the owner marked one as seen that
// started since the hold began. An alert run that failed or that Archon
// cancelled reached nobody, so the next tick starts another.
export function alerted(runs, { repository, queue }, since) {
  const forQueue = (run) =>
    run.workflow_name === ALERT_WORKFLOW &&
    run.metadata?.inputs?.repository === repository &&
    run.metadata?.inputs?.queue === queue;
  return runs.some((run) => forQueue(run) && reachedSince(run, since));
}

// Whether an alert run is still waiting to be seen, or was seen after `since`.
const reachedSince = (run, since) =>
  LIVE.has(run.status) || (run.status === "completed" && Date.parse(run.started_at) >= Date.parse(since));

const TITLE_SHOWN = 70;
const titled = (title) => {
  const text = String(title ?? "").replace(/\s+/gu, " ").trim();
  return text.length > TITLE_SHOWN ? `${text.slice(0, TITLE_SHOWN).replace(/\s+\S*$/u, "")}...` : text;
};
const verb = (number, one, many) => (number === 1 ? one : many);
const count = (number, word) => `${number} ${word}${verb(number, "", "s")}`;

// The paragraphs on a stopped root, by what its newest park asks of the build
// queue's next run (reask.mjs planOfPark); any other park is quoted as it is.
const STOPS = {
  keep: ({ root, page, dropped, park }) => [
    `The workflow tried ${root} again after it stopped, it stopped again, and the workflow no longer retries it. ` +
      `It recorded the last stop as: "${holdOf(park.blocked).reason}"`,
    `To get the queue moving, fix what stopped ${root} and delete the workflow's hold comment on ${page}. ` +
      `The next build run then continues ${root}, and the waiting issues start after it. ${dropped}`,
  ],
  retry: ({ root, page, plan }) => [
    `The workflow held ${root} after a stop and tries it again on the next build run, so this may clear on its own. ` +
      `It recorded the stop as: "${plan.reason}"`,
    `Nothing is needed from you yet. If that try stops too, ${root} stays held until someone fixes what stopped it ` +
      `and deletes the workflow's hold comment on ${page}.`,
  ],
  ask: ({ root, page, plan }) => [
    `${root} waits for your answer to this question: "${plan.question}"`,
    `Your answer releases ${root}. The question is in Archon's attention queue beside this alert, ` +
      `or on ${page} if it was asked there.`,
  ],
  wait: ({ root, page, plan }) => [
    `${root} waits for ${plan.on} to close.`,
    `The build queue releases ${root} on its next run after ${plan.on} closes. ` +
      `Deleting the workflow's wait comment on ${page} releases it sooner.`,
  ],
};

const noted = ({ root, page, dropped, park }) => [
  `${root} is parked with this note: "${park.blocked}"`,
  park.unblocksWhen
    ? `The note says what releases it: "${park.unblocksWhen}" ${dropped}`
    : `Look at ${page}. ${dropped}`,
];

const unexplained = ({ root, page, dropped, branch, reason }) => [
  `${root} has a pushed branch (${branch}) with no pull request, and no comment on the issue says why it stopped. ` +
    `The queue's own status line reads: "${reason}"`,
  `Look at ${page} to see what holds it. ${dropped}`,
];

// Why the root in flight stopped and what ends its stop, one paragraph each.
// `park` is the root's newest park, read the way the build queue's reask
// reads it (reask.mjs planOfPark), or null when the issue has none; `reason`
// is the pick's own status line, quoted only then.
// ASSUMPTION: the repository is on github.com, as closure-run.mjs GITHUB has
// it, so the issue's page is at this address.
function stopOf({ issue, branch, park }, repository, reason) {
  const root = `#${issue}`;
  const page = `https://github.com/${repository}/issues/${issue}`;
  const dropped = `If ${root} should not be built at all, close it and the queue moves on without it.`;
  const facts = { root, page, dropped, branch, reason, park };
  if (!park) {
    return unexplained(facts);
  }
  const plan = planOfPark(park);
  return (STOPS[plan.act] ?? noted)({ ...facts, plan });
}

// The queue held ready work with no root in flight to blame.
function heldAlone(opening, { waiting, reason }) {
  return [
    `${opening} ${count(waiting, "Todo issue")} ${verb(waiting, "is", "are")} ready for it.`,
    `The queue's own status line reads: "${reason}"`,
  ];
}

function alsoHalfBuilt(issues = []) {
  const others = issues.map((issue) => `#${issue}`);
  return others.length > 0 ? ` ${others.join(" and ")} ${verb(others.length, "is", "are")} half built too.` : "";
}

// The queue held ready work behind the root in flight `holding`.
function heldBehind(opening, { waiting, holding, repository, reason }) {
  const title = titled(holding.title);
  return [
    `${opening} ${count(waiting, "Todo issue")} ${verb(waiting, "waits", "wait")} behind ` +
      `#${holding.issue}${title ? ` (${title})` : ""}, which is half built and stopped.` +
      alsoHalfBuilt(holding.others),
    ...stopOf(holding, repository, reason),
  ];
}

// What the owner reads in Archon. `holding` is the first root in flight as
// the pick tells it (route-next.mjs pickRoot), absent on a pick saved before
// picks carried it, and `reason` is the pick's status line, which the text
// quotes only when nothing better says why the root stopped. The alert used
// to quote that line whole. For write-off #142 on 2026-12-12 it read "Todo
// roots wait while #142 is in flight on ... #142 waits because issue #142 is
// parked: The workflow stopped trying this issue after it stopped twice:
// Step root__resolve of the build queue's run failed on #142: Node ...",
// five scripts' wording one inside the other, and the owner could not tell
// what had happened or what to do (owner, 2026-12-12). So the text says, in
// this order, what is held and behind which issue, why that issue stopped,
// and what releases it. Each is a paragraph, because the console shows a
// message's first paragraph as its headline and folds the rest.
export function alertText({ repository, queue, waiting, since, now, reason, holding }) {
  const hours = Math.floor((now - Date.parse(since)) / HOUR);
  const opening = `The ${queue} queue of ${repository} has started no new issue for ${count(hours, "hour")}.`;
  const closing =
    "This alert changes nothing by itself. Mark it as seen once you have looked; " +
    "it comes back after a few hours if the queue is still held.";
  const why = holding
    ? heldBehind(opening, { waiting, holding, repository, reason })
    : heldAlone(opening, { waiting, reason });
  return [...why, closing].join("\n\n");
}

const DEPS = { main: mainCheckout, runs: statusRuns, recent: recentRuns, read: pickOf, start: startRun, now: Date.now };

// Starts the alert when this tick held ready work back and so did every tick
// for ALERT_AFTER_MS before it, unless the owner has the alert already.
// Returns the alert's text, or "" when it started none. `picked` is this
// tick's pick.
// ASSUMPTION: Archon's latest 50 runs of a project (ask.mjs recentRuns) reach
// back about eight hours, since three queues tick every 30 minutes. An alert
// the owner marked as seen leaves that list after about that long, and a hold
// that is still on then raises it again, which is the reminder wanted.
export function idleAlert({ queue, workflow, repository, picked, cwd }, deps = DEPS) {
  if (!heldBack(picked)) {
    return "";
  }
  const folder = deps.main(cwd);
  const recent = deps.recent(folder);
  const since = heldBackSince(recent, workflow, deps.read);
  const now = deps.now();
  if (since === null || now - Date.parse(since) < ALERT_AFTER_MS) {
    return "";
  }
  const seen = new Set(recent.map(({ id }) => id));
  const runs = [...recent, ...liveRuns(deps.runs(folder), recent).filter(({ id }) => !seen.has(id))];
  if (alerted(runs, { repository, queue }, since)) {
    return "";
  }
  const { waiting, reason, holding } = picked;
  const message = alertText({ repository, queue, waiting, since, now, reason, holding });
  deps.start(ALERT_WORKFLOW, [`repository=${repository}`, `queue=${queue}`, `message=${message}`], folder);
  return message;
}

// pbi-queue-alert's first node. Its wait node reads node outputs, and a
// top-level input reaches only the environment.
function textCommand({ message }) {
  const text = String(message ?? "").trim();
  if (!text) {
    throw new Error(`${ALERT_WORKFLOW} was started without a message`);
  }
  return JSON.stringify({ text });
}

runCli({ url: import.meta.url, name: "idle.mjs", commands: { text: textCommand } });

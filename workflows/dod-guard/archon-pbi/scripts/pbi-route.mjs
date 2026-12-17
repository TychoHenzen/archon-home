// The route and fit nodes of pbi-step: which stage the root the run holds
// goes to next, and whether the queue runs the owner that assess picked.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { unlessShort } from "../../archon-shared/scripts/gh-budget.mjs";
import { waitOutOutage } from "../../archon-shared/scripts/network.mjs";
import { unlessChanged } from "../../archon-shared/scripts/project-changed.mjs";
import { readHandoff } from "./handoff.mjs";
import { historyOf, issueOf, readJson, writeJson } from "./pbi-io.mjs";
import { noteOf, pendingFor, readPending, reviewNoteOf } from "./pending.mjs";
import { readQueue } from "./queue.mjs";
import { REROUTE_FILE, pendingReroute } from "./resolve.mjs";
import { builtSpec, misfit, ownersOf, routeRoot, secondReview, specBuild } from "./route.mjs";
import { flowOf } from "./spec.mjs";

// What routeRoot calls to read the root's handoff verdict. A read that fails
// leaves the route as it was and goes to the run's log.
export function handoffReader(repository, issue, { branches }) {
  return () => {
    const { verdict, problem } = readHandoff({ repository, issue, branches });
    if (problem) {
      process.stderr.write(`${problem}\n`);
    }
    return verdict;
  };
}

// What the step's later nodes read about the root besides its route:
// whether its pull request has its one review, and its flow and build.
function routeFacts({ classified, verdicts }, number, read) {
  const group = classified.groups.find(({ rootIssueNumber }) => rootIssueNumber === number);
  return {
    reviewed: verdicts.get(number)?.reviewed === true,
    flow: group?.flow ?? read,
    build: group?.build ?? "plan",
  };
}

// Runs `work`, or gives `stopped(reason)` when the Project cannot be read now:
// GitHub's API budget is short, or the Project changed while it was read.
const unlessDeferred = (work, stopped) => unlessChanged(() => unlessShort(work, stopped), stopped);

// One step's route for the root the run holds. It is written beside the
// history so close can tell a run that stopped from one that did not.
// When GitHub's API budget is too low to read the Project, the route stops
// with the root still in this queue, so close leaves it unparked and the
// queue's next run carries on with it. So does a read that found the Project
// changed under it (project-changed.mjs): the root itself is fine, and the
// next run reads the Project again. A route that runs a stage carries
// the directions waiting on the root (pending.mjs), and stops when their
// read finds the issue gone. `queueOf` and `pendingOf` are the tests' seams.
export function routeOf(options, seams = {}) {
  const { queue, repository, dir, issue, history, flow = "plan" } = options;
  const { queueOf = readQueue, pendingOf = readPending } = seams;
  const number = issueOf(issue);
  const read = flowOf(flow);
  const stopped = (reason) => ({ action: "stop", issue: number, reason, at: queue });
  const queued = unlessDeferred(() => queueOf({ queue, repository, dir, only: number, flow: read }), stopped);
  if (queued.action === "stop") {
    return queued;
  }
  const { classified, verdicts } = queued;
  const reroutes = reroutesOf(dir);
  const pending = pendingReroute(reroutes, number);
  const handoff = handoffReader(repository, number, classified);
  const routed = routeRoot(queue, classified, verdicts, historyOf(history), number, pending, handoff);
  const readIt = () => pendingOf(repository, number);
  const directions = pendingFor(routed.action, number, readIt);
  if (directions.stop) {
    return stopped(directions.stop);
  }
  // A route that stops leaves the reroute unfollowed; the run ends anyway.
  if (pending && routed.action !== "stop") {
    pending.followed = true;
    writeJson(join(dir, REROUTE_FILE), reroutes);
  }
  const facts = routeFacts(queued, number, read);
  const chose = routed.chose ?? "";
  const review = reviewNoteOf(directions, routed.note);
  return { ...routed, ...noteOf(directions, routed.note), review_note: review, ...facts, chose };
}

// A route reads GitHub and repairs it only as the closure plan says, so it runs
// again once a lost connection is back, and the worker loses no work to it.
// ASSUMPTION: the next read of the Project shows whatever the cut-off try
// already applied, so no repair is made twice.
export function routeCommand(options) {
  const out = waitOutOutage(() => routeOf(options));
  writeJson(join(options.dir, "route.json"), out);
  return JSON.stringify(out);
}

export function reroutesOf(dir) {
  const file = join(dir, REROUTE_FILE);
  return existsSync(file) ? readJson(file) : [];
}

// assess picks among every In Progress owner; the queue runs only its own.
// A pull request gets one review: `reviewed` is route's word that it has it,
// and then review-pr is refused in every queue, whatever assess read.
// `assess` names the file that holds assess's choice, not the choice: a long
// one outgrows a Windows command line (32,767 characters).
export function fitCommand({ queue, issue, assess, reviewed, build = "plan" }) {
  const picked = readJson(assess);
  if (picked.owner === "review-pr" && String(reviewed) === "true") {
    return JSON.stringify({ ...picked, owner: "blocked", ...secondReview(issueOf(issue), picked.pull_request) });
  }
  if (picked.owner === "next-ticket" && specBuild(build) && picked.pull_request > 0) {
    return JSON.stringify({ ...picked, owner: "blocked", ...builtSpec(issueOf(issue), picked.pull_request) });
  }
  if (picked.owner === "blocked" || ownersOf(queue).includes(picked.owner)) {
    return JSON.stringify(picked);
  }
  return JSON.stringify({ ...picked, owner: "blocked", ...misfit(queue, issueOf(issue), picked.owner, picked.reason) });
}

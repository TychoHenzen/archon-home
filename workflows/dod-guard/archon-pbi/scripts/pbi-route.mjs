// The route and fit nodes of pbi-step: which stage the root the run holds
// goes to next, and whether the queue runs the owner that assess picked.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { waitOutOutage } from "../../archon-shared/scripts/network.mjs";
import { unlessDeferred } from "../../archon-shared/scripts/project-changed.mjs";
import { asideRoute } from "./aside.mjs";
import { readHandoff } from "./handoff.mjs";
import { historyOf, issueOf, readJson, writeJson } from "./pbi-io.mjs";
import { STAGE_ACTIONS, noteOf, pendingFor, readPending, reviewNoteOf } from "./pending.mjs";
import { readQueue } from "./queue.mjs";
import { REROUTE_FILE, pendingReroute } from "./resolve.mjs";
import { builtSpec, misfit, oneLine, ownersOf, routeRoot, secondReview, specBuild } from "./route.mjs";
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

// One step's route for the root the run holds. It is written beside the
// history so close can tell a run that stopped from one that did not.
// When GitHub's API budget is too low to read the Project, the route stops
// with the root still in this queue, so close leaves it unparked and the
// queue's next run carries on with it. So does a read that found the Project
// changed under it (project-changed.mjs): the root itself is fine, and the
// next run reads the Project again. A route that runs a stage carries
// the directions waiting on the root (pending.mjs), and stops when their
// read finds the issue gone. A resolver's send-back with its own written
// direction waits like those: the route names it in `rerouted` (its place in
// the run's reroutes), and settle marks it followed once the step ran
// (markFollowed), so a step cut off before that gets it again (#191).
// `queueOf` and `pendingOf` are the tests' seams.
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
  const handoffOf = handoffReader(repository, number, classified);
  const look = { readiness: verdicts, history: historyOf(history), issue: number, reroute: pending, handoffOf };
  const routed = routeRoot(queue, classified, look);
  const readIt = () => pendingOf(repository, number);
  const directions = pendingFor(routed.action, number, readIt);
  if (directions.stop) {
    return stopped(directions.stop);
  }
  const rerouted = reroutedOf({ dir, reroutes, pending }, routed.action);
  const facts = routeFacts(queued, number, read);
  const chose = routed.chose ?? "";
  const review = reviewNoteOf(directions, routed.note);
  return { ...routed, ...noteOf(directions, routed.note), review_note: review, ...facts, chose, rerouted };
}

// The reroute a route that runs a stage hands that stage, as its place among
// the run's reroutes counted from 1, or 0 for none. Only the resolver's own
// `note` says whether a direction waits: the routed note adds the workflow's
// sentence naming its choice. With no direction, or a route that runs no
// stage, the reroute counts as followed now.
function reroutedOf({ dir, reroutes, pending }, action) {
  if (!pending) {
    return 0;
  }
  if (STAGE_ACTIONS.has(action) && oneLine(pending.note)) {
    return reroutes.indexOf(pending) + 1;
  }
  // A route that stops leaves the reroute unfollowed; the run ends anyway.
  if (action !== "stop") {
    pending.followed = true;
    writeJson(join(dir, REROUTE_FILE), reroutes);
  }
  return 0;
}

// Records that the step which carried reroute number `rerouted` (see
// reroutedOf) ran, whatever it ended with: a stage that read the direction
// and then stopped did read it. A step that a usage limit cut off never
// reaches this, so the next route hands the direction over again.
export function markFollowed(dir, rerouted) {
  const reroutes = reroutesOf(dir);
  const sent = reroutes[Number(rerouted) - 1];
  if (!sent || sent.followed) {
    return;
  }
  sent.followed = true;
  writeJson(join(dir, REROUTE_FILE), reroutes);
}

// A route reads GitHub and repairs it only as the closure plan says, so it runs
// again once a lost connection is back, and the worker loses no work to it.
// ASSUMPTION: the next read of the Project shows whatever the cut-off try
// already applied, so no repair is made twice.
// A run whose checkout stepped aside stops before it reads anything (#267).
export function routeCommand(options) {
  const out = asideRoute(options) ?? waitOutOutage(() => routeOf(options));
  writeJson(join(options.dir, "route.json"), out);
  return JSON.stringify(out);
}

export function reroutesOf(dir) {
  const file = join(dir, REROUTE_FILE);
  return existsSync(file) ? readJson(file) : [];
}

function secondReviewOf(picked, { issue, reviewed }) {
  const again = picked.owner === "review-pr" && String(reviewed) === "true";
  return again ? secondReview(issueOf(issue), picked.pull_request) : null;
}

function builtSpecOf(picked, { issue, build }) {
  const built = picked.owner === "next-ticket" && specBuild(build) && picked.pull_request > 0;
  return built ? builtSpec(issueOf(issue), picked.pull_request) : null;
}

// Readiness placed this root in merge because an open PR exists. A fallback
// assess that loses that identity must not launch a new implementation.
function lostMergePull(picked, { queue, issue }) {
  if (queue !== "merge" || picked.owner !== "next-ticket" || picked.pull_request > 0) return null;
  return {
    blocked: `#${issue} entered merge with an open PR, but assess lost its identity: ${picked.reason}`,
    unblocks_when: "Re-read the actual open PR and its branch; do not start a duplicate implementation.",
  };
}

function misfitOf(picked, { queue, issue }) {
  const fits = picked.owner === "blocked" || ownersOf(queue).includes(picked.owner);
  return fits ? null : misfit(queue, issueOf(issue), picked);
}

// assess picks among every In Progress owner; the queue runs only its own.
// A pull request gets one review: `reviewed` is route's word that it has it,
// and then review-pr is refused in every queue, whatever assess read.
// `assess` names the file that holds assess's choice, not the choice: a long
// one outgrows a Windows command line (32,767 characters).
export function fitCommand({ queue, issue, assess, reviewed, build = "plan" }) {
  const picked = readJson(assess);
  const asked = { queue, issue, reviewed, build };
  const refusal = secondReviewOf(picked, asked) ?? builtSpecOf(picked, asked) ??
    lostMergePull(picked, asked) ?? misfitOf(picked, asked);
  return JSON.stringify(refusal ? { ...picked, owner: "blocked", ...refusal } : picked);
}

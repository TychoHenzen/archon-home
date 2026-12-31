// The route and fit nodes of pbi-step: which stage the root the run holds
// goes to next, and whether the queue runs the owner that assess picked.
import { join } from "node:path";
import { waitOutOutage } from "../../archon-shared/scripts/network.mjs";
import { unlessDeferred } from "../../archon-shared/scripts/project-changed.mjs";
import { asideRoute } from "./aside.mjs";
import { readHandoff } from "./handoff.mjs";
import { historyOf, issueOf, writeJson } from "./pbi-io.mjs";
import { noteOf, pendingFor, readPending, reviewNoteOf } from "./pending.mjs";
import { readQueue } from "./queue.mjs";
import { pendingReroute } from "./resolve.mjs";
import { reroutedOf, reroutesOf } from "./pbi-reroutes.mjs";
export { reroutesOf, markFollowed } from "./pbi-reroutes.mjs";
export { fitCommand } from "./pbi-fit.mjs";
import { routeRoot } from "./route.mjs";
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

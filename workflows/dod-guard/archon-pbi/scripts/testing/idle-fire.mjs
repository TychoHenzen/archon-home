// One fire of a queue against the stubbed GitHub of the idle-fire tests (idle-github.mjs), and the build
// queue's sweep that follows an idle one.
import assert from "node:assert/strict";
import { join } from "node:path";
import { scratch } from "../../../archon-shared/scripts/testing.mjs";
import { pickFrom } from "../pick-read.mjs";
import { pickQueue } from "../pick-queue.mjs";
import { classify } from "../queue.mjs";
import { reaskPlan, sweep } from "../reask.mjs";
import { sweepSnapshot } from "../reask-tick.mjs";
import { waitStates } from "../waited.mjs";
import { REPO } from "./idle-rows.mjs";

export const decider = (queue) => (read) =>
  pickFrom(queue, {
    ...read,
    held: new Map(),
    preview: false,
    todoLimit: queue === "refine" ? 8 : null,
    mergeLimit: queue === "build" ? 3 : null,
  });

// One fire's pick of `queue`, with the repository's snapshots saved in `store`. `seams` replace the hub's.
export function fire(t, queue, hub, store, seams = {}) {
  const dir = scratch(t, "pbi-fire-");
  const picked = pickQueue({ queue, repository: REPO, dir, decide: decider(queue) }, { ...hub.seams, ...seams, store });
  return { dir, picked };
}

// The build queue's sweep after its pick (pbi.mjs reask), as an idle fire runs it: it reads the snapshot the
// pick left in `dir`. Each GitHub read and each write it makes goes to `hub.calls`.
export function sweptAfter(hub, dir) {
  const whole = () => assert.fail("the sweep read the whole Project");
  const taken = sweepSnapshot({ picked: join(dir, "annotated.json"), repository: REPO, dir }, { take: whole });
  const planned = reaskPlan({ groups: classify(taken).groups, issues: taken.issues, asking: new Set() });
  const call = (name, reply) => (...args) => {
    hub.calls.push(`${name} ${JSON.stringify(args)}`);
    return reply;
  };
  const deps = {
    answer: call("comments", null),
    put: call("put", undefined),
    park: call("park", { ok: true }),
    isOpen: call("issue", true),
    note: call("note", undefined),
    now: () => 0,
  };
  return sweep({ plan: waitStates(planned, taken), repository: REPO, cwd: dir, deadline: 1 }, deps);
}

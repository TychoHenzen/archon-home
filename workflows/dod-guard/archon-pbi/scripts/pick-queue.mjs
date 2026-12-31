// The pick's read of the queue. An idle fire should cost a handful of
// GitHub reads, not the whole Project (unchanged.mjs), so the pick first
// asks GitHub what changed since the repository's queues saved their last
// snapshot, and the fire ends there when nothing that changed could give its
// own queue work. That takes two steps. When the answer matches the saved one
// and holds nothing to do, the saved snapshot stands. When it does not, the
// pick reads again only the active issues that changed, applies them to the
// saved snapshot and decides on that (pick-changes.mjs): a fire whose queue is
// still idle ends there, with the patched snapshot copied to `dir` for the
// build queue's sweep (reask-tick.mjs). Any other fire reads the whole
// Project before it acts and saves it for the next fire. The merge queue
// reads it while a saved snapshot still holds closes to apply.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { ghLimits, withinBudget } from "../../archon-shared/scripts/gh-budget.mjs";
import { fullSnapshot } from "./closure-run.mjs";
import { inTime, isOutOfTime, timeoutFor, waitingFor } from "./deadline.mjs";
import { patchedSnapshot, reads } from "./pick-changes.mjs";
import { coversRoots, savePatched } from "./pick-save.mjs";
import { classify, readinessOf } from "./queue.mjs";
import { ghPulls } from "./open-pulls.mjs";
import { comparable, isAged, probe, readStored, storeDir, storeEntry, unchanged } from "./unchanged.mjs";

const { localDate } = await importDodGuard("lib", "friction-log.mjs");

// The change query's answer, or null when it failed: a failed query costs
// this fire a full read, never a decision on an old snapshot.
function probed(repository, deadline, { gh, probeSpawn: spawn }) {
  try {
    return probe(repository, { gh, deadline, spawn });
  } catch (error) {
    if (isOutOfTime(error)) throw error;
    reads(error.message);
    return null;
  }
}

// The pick's decision. `decide({ classified, verdicts })` is pickFrom's. The
// pick's `deadline` (deadline.mjs) bounds the whole read, as it does in
// queue.mjs readQueue: no read starts after it, and it throws OutOfTime.
// `seams` are the tests': `gh` answers the change query and the read of the
// changed issues, `details` and `annotate` stand in for details.mjs
// readDetails and closure-run.mjs reannotate, `take` takes the whole
// snapshot as closure-run.mjs fullSnapshot does, `readPulls` is ghPulls's,
// `store` the folder the snapshots are saved in ("" for none), `now` the
// clock, and `limits` gh-budget.mjs's.
export function pickQueue(options, seams = {}) {
  const { deadline = null } = options;
  const limits = (original) => {
    try {
      return waitingFor(deadline, "the GitHub rate-limit check", () =>
        (seams.limits ?? ghLimits)({ timeout: timeoutFor(deadline) || undefined, spawn: seams.budgetSpawn }));
    } catch (error) {
      throw original && isOutOfTime(error) ? original : error;
    }
  };
  const recheck = (error) => !isOutOfTime(error) && (deadline === null || Date.now() < deadline);
  return withinBudget(() => pickRead(options, seams), { limits, recheck });
}

function pickRead(options, seams) {
  const { store = storeDir(), now = Date.now } = seams;
  const at = now();
  const { repository, deadline = null } = options;
  const looked = store ? probed(repository, deadline, seams) : null;
  const saved = store ? readStored(store, repository) : null;
  const fire = { at, today: localDate(new Date(at)), looked, saved, store };
  return fromSaved(options, seams, fire) ?? fromWhole(options, seams, fire);
}

// Whether the saved snapshot can be judged against what GitHub shows now
// (unchanged.mjs comparable) and, for the merge queue, holds no closes to
// apply.
function trusted({ queue, apply = true }, { saved, at, today, looked }) {
  const closing = queue === "merge" && apply && saved?.pending !== 0;
  return !closing && comparable(saved, looked, { now: at, today });
}

// The pick on `snapshot` when it finds nothing to do there, or null.
function idleOn({ repository, flow = "plan", decide }, snapshot, saved) {
  const classified = classify(snapshot, { flow, repository });
  // Unparking can create an in-progress root even when all open PRs stayed
  // the same. Missing readiness would wrongly route it to the build queue.
  if (!coversRoots(classified, saved.verdicts)) {
    reads("the in-progress roots changed; their merge readiness must be read");
    return null;
  }
  const picked = decide({ classified, verdicts: new Map(saved.verdicts) });
  return picked.state === "idle" ? picked : null;
}

// The idle pick, with `snapshot` copied to `dir` for the build queue's sweep.
function settled({ dir }, picked, { saved, snapshot, why }) {
  writeFileSync(join(dir, "annotated.json"), JSON.stringify(snapshot));
  process.stderr.write(`pick found nothing to do in the Project snapshot of ${saved.at}: ${why}\n`);
  return { ...picked, unchangedSince: saved.at };
}

const isCurrent = ({ saved, looked, at }) => !isAged(saved, at) && unchanged(saved, looked);

// The idle pick on the snapshot the fire judges by, and why that snapshot is enough: the saved one when
// GitHub shows no change since, else the saved one patched with what changed, which an idle fire saves for the
// next one (pick-save.mjs). `idle` is the pick on the saved one, and travels in `fire`. The pick is null when
// what changed gives the queue work or cannot be patched.
function judged(options, seams, fire) {
  const { saved, idle } = fire;
  if (isCurrent(fire)) {
    return { picked: idle, snapshot: saved.snapshot, why: "GitHub shows no change since" };
  }
  const aging = { ...fire, aged: isAged(saved, fire.at) };
  const patched = patchedSnapshot(options, seams, aging);
  const picked = patched && idleOn(options, patched.snapshot, saved);
  if (picked) {
    savePatched(options, aging, patched);
  }
  return { picked, snapshot: patched?.snapshot, why: "what changed since gives it no work" };
}

// The pick from the saved snapshot, or null when the fire reads the whole Project: the saved snapshot holds
// work, or what changed since could give the queue some.
function fromSaved(options, seams, fire) {
  const { saved } = fire;
  const idle = trusted(options, fire) && idleOn(options, saved.snapshot, saved);
  const found = idle && judged(options, seams, { ...fire, idle });
  return found?.picked ? settled(options, found.picked, { saved, ...found }) : null;
}

// The pick from a read of the whole Project, saved for the repository's
// next fire whenever the change query answered.
function fromWhole(options, seams, { at, today, looked, store }) {
  const { queue, repository, dir, apply = true, flow = "plan", deadline = null } = options;
  const { take = fullSnapshot, readPulls = ghPulls(repository) } = seams;
  const plan = Boolean(store);
  const { read, pending } = take({ queue, repository, dir, apply, plan, deadline });
  const classified = classify(read, { flow, repository });
  const timed = (branch, policyNumber) => {
    inTime(deadline);
    return readPulls(branch, policyNumber);
  };
  const verdicts = readinessOf(classified, timed);
  if (looked) {
    const when = { at: new Date(at).toISOString(), on: today };
    const { fingerprint, watch } = looked;
    const saved = { repository, ...when, fingerprint, watch, pending, snapshot: read };
    storeEntry(store, { ...saved, verdicts: [...verdicts] });
  }
  return options.decide({ classified, verdicts });
}

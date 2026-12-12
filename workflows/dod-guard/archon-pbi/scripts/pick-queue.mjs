// The pick's read of the queue. An idle fire should cost a handful of
// GitHub reads, not the whole Project (unchanged.mjs), so the pick first
// asks GitHub whether anything changed since the repository's queues saved
// their last snapshot. When nothing did and that snapshot holds nothing to
// do, the fire ends there, with the snapshot copied to `dir` for the build
// queue's sweep (reask-tick.mjs). Any other fire reads the whole Project
// before it acts and saves it for the next fire. The merge queue reads it
// while a saved snapshot still holds closes to apply.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { withinBudget } from "../../archon-shared/scripts/gh-budget.mjs";
import { fullSnapshot } from "./closure-run.mjs";
import { inTime } from "./deadline.mjs";
import { classify, readinessOf } from "./queue.mjs";
import { ghPulls } from "./ready.mjs";
import {
  probe,
  readStored,
  stillCurrent,
  storeDir,
  storeEntry,
} from "./unchanged.mjs";

const { localDate } = await importDodGuard("lib", "friction-log.mjs");

// The change query's answer, or null when it failed: a failed query costs
// this fire a full read, never a decision on an old snapshot.
function probed(repository, gh) {
  try {
    return probe(repository, gh ? { gh } : {});
  } catch (error) {
    const said = error.message.trim();
    process.stderr.write(`pick reads the whole Project: ${said}\n`);
    return null;
  }
}

// The pick's decision. `decide({ classified, verdicts })` is pickFrom's. The
// pick's `deadline` (deadline.mjs) bounds the whole read, as it does in
// queue.mjs readQueue: no read starts after it, and it throws OutOfTime.
// `seams` are the tests': `gh` answers the change query, `take` takes the
// whole snapshot as closure-run.mjs fullSnapshot does, `readPulls` is
// ghPulls's, `store` the folder the snapshots are saved in ("" for none),
// `now` the clock, and `limits` gh-budget.mjs's.
export function pickQueue(options, seams = {}) {
  const budget = seams.limits ? { limits: seams.limits } : {};
  return withinBudget(() => pickRead(options, seams), budget);
}

function pickRead(options, seams) {
  const { store = storeDir(), now = Date.now } = seams;
  const at = now();
  const { repository } = options;
  const fingerprint = store ? probed(repository, seams.gh) : null;
  const saved = store ? readStored(store, repository) : null;
  const fire = { at, today: localDate(new Date(at)), fingerprint, store };
  return fromSaved(options, saved, fire) ?? fromWhole(options, seams, fire);
}

// Whether `saved` still shows GitHub (unchanged.mjs stillCurrent) and, for
// the merge queue, holds no closes to apply.
function trusted({ queue, apply = true }, saved, { at, today, fingerprint }) {
  const closing = queue === "merge" && apply && saved?.pending !== 0;
  return !closing && stillCurrent(saved, fingerprint, { now: at, today });
}

// The pick from the saved snapshot when the pick may trust it and finds
// nothing to do there, or null.
function fromSaved(options, saved, fire) {
  if (!trusted(options, saved, fire)) {
    return null;
  }
  const { repository, dir, flow = "plan", decide } = options;
  const classified = classify(saved.snapshot, { flow, repository });
  const picked = decide({ classified, verdicts: new Map(saved.verdicts) });
  if (picked.state !== "idle") {
    return null;
  }
  writeFileSync(join(dir, "annotated.json"), JSON.stringify(saved.snapshot));
  const note = `nothing to do in the Project snapshot of ${saved.at}`;
  process.stderr.write(`pick found ${note}: GitHub shows no change since\n`);
  return { ...picked, unchangedSince: saved.at };
}

// The pick from a read of the whole Project, saved for the repository's
// next fire whenever the change query answered.
function fromWhole(options, seams, { at, today, fingerprint, store }) {
  const { queue, repository, dir, apply = true, flow = "plan", deadline = null } = options;
  const { take = fullSnapshot, readPulls = ghPulls(repository) } = seams;
  const plan = Boolean(store);
  const { read, pending } = take({ queue, repository, dir, apply, plan, deadline });
  const classified = classify(read, { flow, repository });
  const timed = (branch) => {
    inTime(deadline);
    return readPulls(branch);
  };
  const verdicts = readinessOf(classified, timed);
  if (fingerprint) {
    const when = { at: new Date(at).toISOString(), on: today };
    const saved = { repository, ...when, fingerprint, pending, snapshot: read };
    storeEntry(store, { ...saved, verdicts: [...verdicts] });
  }
  return options.decide({ classified, verdicts });
}

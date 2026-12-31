// Dispatch's durable receipt record is independent of preview and trigger IO.
import { forgetFires, settleFires, withFire } from "./dispatch-late.mjs";
import { readState, writeState } from "./dispatch-state.mjs";

// A stage Archon is still preparing counts as started: its fire goes on after
// this run, and starting the stage again next time would add a second one.
export const hasStarted = ({ status }) => ["admitted", "queued", "preparing"].includes(status);

// What the record keeps after a run: the first sight of an interval stage, the
// start of each stage a run was admitted for, and where each fire that Archon
// is still preparing goes on writing its answer (dispatch-late.mjs).
function recorded(state, { remember, fired }, at) {
  const stages = { ...state.stages };
  for (const name of remember) {
    stages[name] = { at };
  }
  let fires = state.fires ?? [];
  for (const { stage, id, run, pending } of fired.filter(hasStarted)) {
    fires = withFire({ stages: state.stages, fires }, { stage, id, at, pending });
    stages[stage] = { at, run };
  }
  return { stages, ...(fires.length > 0 ? { fires } : {}) };
}

// When the run's fire began: the time the plan was made, so a queue's heartbeat
// does not slip by what the previews took. The record keeps it as the start,
// and the look for a run Archon began after the fire starts from it.
export const fireTime = (plan, now) => plan.at ?? new Date(now).toISOString();

// Saves the record of what this run started, and says why when it cannot: a
// record never saved leaves every interval stage waiting for good. The same
// save settles the earlier runs' fires (dispatch-late.mjs), deleting their
// folders only after it, so a node that stops before it loses no answer.
export function keepRecord({ state, repository, plan, fired, now, alive, started }) {
  const at = fireTime(plan, now);
  const settled = settleFires(readState(state, repository), { alive, started, now });
  try {
    writeState(state, repository, recorded(settled.state, { remember: plan.remember, fired }, at));
  } catch (error) {
    const why = `the record of what it started could not be saved (${error.message})`;
    return { unsaved: `${why}, so the interval stages never start`, late: settled.late };
  }
  forgetFires(settled.ended);
  return { unsaved: "", late: settled.late };
}

// The pick's read of the Project, and the root it takes from it.
import { unlessShort } from "../../archon-shared/scripts/gh-budget.mjs";
import { unlessChanged } from "../../archon-shared/scripts/project-changed.mjs";
import { unlessLate } from "./deadline.mjs";
import { pickQueue } from "./pick-queue.mjs";
import { mergeGate, pickRoot, refineGate } from "./route.mjs";
import { heldElsewhere } from "./worktrees.mjs";

// What pick reports from the queue it read. While `todoLimit` Todo roots or
// more are ready for the build queue (route-gates.mjs refineGate), the refine queue
// refines only what a root in flight waits for, and otherwise goes idle; a
// pick-only run says so too rather than name a root. The build queue starts
// no Todo root while `mergeLimit` roots or more wait for the merge queue
// (route-gates.mjs mergeGate), but still resumes its other work. The merge queue
// has no gate. `held` is heldElsewhere's map.
export function pickFrom(queue, { classified, verdicts, held, preview, todoLimit = null, mergeLimit = null }) {
  const gates = {
    refine: () => refineGate(classified, todoLimit),
    build: () => mergeGate(classified, verdicts, mergeLimit),
  };
  const wait = gates[queue]?.() ?? "";
  const picked = pickRoot(queue, classified, { readiness: verdicts, held, wait });
  const taken = preview ? "preview" : "picked";
  return { state: picked.issue === null ? "idle" : taken, ...picked };
}

// The pick's read of the Project, and the root it takes from it. A tick
// GitHub's API budget cannot pay for is busy, and so is one whose read runs
// past the pick's own limit, `deadline` (deadline.mjs): the next tick picks.
// `ranOut` says when that limit passed, and reask then skips the tick too.
// A read that found the Project changed under it (project-changed.mjs) is
// busy as well: nothing is chosen from a short or long list, and `changed`
// makes reask skip the tick, so the next tick reads the Project once.
// The read itself is pick-queue.mjs pickQueue's, which reads the whole
// Project only when GitHub changed since the repository's last snapshot or
// the queue has work. `held` is the tests' seam, and `seams` are pickQueue's.
export function pickRead(
  { queue, repository, dir, preview, todoLimit, mergeLimit, flow, deadline },
  { held = heldElsewhere, ...seams } = {},
) {
  const busy = (reason) => ({ state: "busy", issue: null, reason });
  const changed = (reason) => ({ ...busy(reason), changed: true });
  const late = (error) => {
    const ranOut = new Date(error.deadline).toISOString();
    return { ...busy(error.message), ranOut };
  };
  const decide = ({ classified, verdicts }) => {
    const seen = { classified, verdicts, held: held(process.cwd()), preview };
    return pickFrom(queue, { ...seen, todoLimit, mergeLimit });
  };
  const picked = () => {
    const query = { queue, repository, dir, apply: !preview, flow, deadline, decide };
    return pickQueue(query, seams);
  };
  const read = () => unlessShort(picked, busy);
  return unlessLate(() => unlessChanged(read, changed), late);
}

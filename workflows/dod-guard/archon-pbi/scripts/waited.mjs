// What the build queue's sweep knows of the issues its wait parks wait for
// (reask.mjs). The sweep runs after every pick, an idle one too, so reading
// each waited issue from GitHub would grow an idle fire's reads with its
// parks. The snapshot the pick read already holds the Project's issues, and
// it is as current as GitHub: the pick reads the Project again once any
// issue changes (unchanged.mjs).
import { refTarget } from "./parks.mjs";

const sameName = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

// Whether the issue `on` names is open, as `snapshot` holds it, or null when
// the snapshot does not hold it: an issue of another repository, or a pull
// request, which the sweep then reads from GitHub.
function openIn(snapshot, on) {
  const target = refTarget(on, snapshot.repository);
  const here = sameName(target.repository, snapshot.repository);
  const found = snapshot.issues.find(({ number }) => number === target.number);
  return here && found ? found.state === "open" : null;
}

// `plan` (reask.mjs reaskPlan) with each wait step given `open`.
export function waitStates(plan, snapshot) {
  return plan.map((step) =>
    step.act === "wait" ? { ...step, open: openIn(snapshot, step.on) } : step,
  );
}

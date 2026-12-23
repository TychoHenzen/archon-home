// The bindings whose stage a pbi-dispatch run leaves out. Such a stage starts
// no run, so a binding of it that has none is not stopped.
import { resolve } from "node:path";
import { STAGES } from "../../archon-pbi/scripts/dispatch-stages.mjs";

const sameFolder = (a, b) => resolve(String(a ?? "")).toLowerCase() === resolve(String(b ?? "")).toLowerCase();

const stagesOf = (dispatch) => String(dispatch.inputs?.stages ?? "").split(/[\s,]+/u).filter(Boolean);

// Whether a dispatch run of the same checkout, whose `stages` input is
// `listed`, never starts the stage of `binding`.
function leavesOut(dispatch, listed, { workflow, cwd }) {
  const stage = STAGES.find((candidate) => candidate.workflow === workflow);
  return Boolean(stage) && sameFolder(cwd, dispatch.cwd) && !listed.includes(stage.name);
}

// The ids of the bindings whose stage a dispatch run leaves out, so no run of
// theirs is due.
export function leftOut(bindings) {
  const dispatches = bindings.filter(({ workflow, problem }) => workflow === "pbi-dispatch" && !problem);
  return new Set(
    dispatches.flatMap((dispatch) => {
      const listed = stagesOf(dispatch);
      const left = bindings.filter((binding) => listed.length > 0 && leavesOut(dispatch, listed, binding));
      return left.map(({ id }) => id);
    }),
  );
}

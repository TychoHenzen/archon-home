// The linked-project lookup as the Project lookup tests drive it: linked-
// project.mjs as a runner that gives the replies in order, and a pause that
// records each wait.
import { linkedProject } from "../backlog.mjs";

export const PAUSES = [2000, 8000];
export const REPOSITORY = "TychoHenzen/CardCleaner";
export const PROJECT = { ownerLogin: "TychoHenzen", number: 7, title: "Board" };
export const LINKED = {
  status: 0,
  stdout: `${JSON.stringify({ outcome: "resolved", project: PROJECT })}\n`,
  stderr: "",
};
export const failedWith = (said) => ({
  status: 2,
  stdout: "",
  stderr:
    "linked-project failed: graphql repository.projectsV2: gh failed: " +
    `${said}\n`,
});

export function lookup(...replies) {
  const calls = [];
  const waits = [];
  const run = (...call) => {
    calls.push(call);
    return replies[calls.length - 1];
  };
  const retry = { pauses: PAUSES, pause: (ms) => waits.push(ms) };
  const find = () => linkedProject(run, REPOSITORY, retry);
  return { calls, waits, find };
}

// The run folder and the checkout of a test-first build: the state and the
// issue's text kept between the script nodes, and the writes to the checkout
// that more than one of them makes.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { discardSubmodules } from "../../archon-shared/scripts/submodules.mjs";
import { git, pushed } from "./build-start.mjs";
import { postComment, runProcess } from "./discoveries.mjs";
import { abandoned, closeCapped, nextTurn } from "./tdd.mjs";

export const statePath = (dir) => join(dir, "state.json");
export const readState = (dir) => JSON.parse(readFileSync(statePath(dir), "utf8"));
export const writeState = (dir, state) => writeFileSync(statePath(dir), `${JSON.stringify(state, null, 2)}\n`);
// The issue's text, which start keeps, so the tester's turn can check that
// the words it names are the issue's own.
export const issuePath = (dir) => join(dir, "issue.md");
export const issueText = (dir) => (existsSync(issuePath(dir)) ? readFileSync(issuePath(dir), "utf8") : "");

// Drops whatever the turn left in the working tree. `to` is the commit to go
// back to: the turn's base keeps the work before it, origin/<branch> also
// drops a red test that never went green.
export function discard(repo, to) {
  git(repo, ["reset", "-q", "--hard", to]);
  git(repo, ["clean", "-fdq"]);
  discardSubmodules(repo);
}

// The writes closeCapped makes for an example the cycle limit closed: an
// empty commit whose `Example` trailer marks it done, as coveredCheck's does,
// the push, and the note on the issue.
export function capWriter(repo, dir) {
  return {
    commit: ([subject, body]) => git(repo, ["commit", "-q", "--allow-empty", "-m", subject, "-m", body]),
    push: (branch) => pushed(repo, branch),
    reset: (branch) => discard(repo, `origin/${branch}`),
    note: ({ repository, issue, body }) => postComment(runProcess, { repository, issue, body, scratch: dir }),
  };
}

// The state with any turn that never reached its verdict counted as a failed
// try, and the checkout cleared of what it left.
export function settled(dir, repo) {
  const state = readState(dir);
  if (!state.pending) {
    return state;
  }
  const crashed = abandoned(state);
  discard(repo, nextTurn(crashed).state === "blocked" ? `origin/${state.branch}` : state.pending.base);
  const after = closeCapped(crashed, capWriter(repo, dir));
  writeState(dir, after);
  return after;
}

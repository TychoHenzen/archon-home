// A stubbed GitHub for the tests of what a queue fire reads (pick-queue.mjs). `state.issues` are the
// Project's rows as GitHub has them (idle-rows.mjs). The stub answers the change query (unchanged.mjs) and
// the read of changed issues (details.mjs) from `state`, and records every call a fire makes, so a test can
// count the requests the fire cost. The whole snapshot reads as dod-guard's closure snapshot does: a page
// of Project items per 100, each issue's sub-issues, comments and blockers, the open pull requests and
// branches, and the epic search.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROBE_QUERY } from "../unchanged.mjs";
import { detailAnswer, probeAnswer } from "./idle-answers.mjs";
import { REPO, snapshotOf } from "./idle-rows.mjs";

export const HOUR = 3600 * 1000;
// 09:00 on 2026-12-10 by this machine's clock. The classifier reads the local date (unchanged.mjs comparable), so
// the tests keep every fire on this local day: a UTC time three hours on would cross midnight east of UTC+9.
export const MORNING = new Date(2026, 11, 10, 9, 0).getTime();
// Every fire's preflight names the repository with one `gh repo view` (repository.mjs repositoryOf),
// whatever the Project holds.
export const PREFLIGHT_READS = 1;
// 15:00 UTC on 2026-12-06, when the budget refills.
const RESET = Date.UTC(2026, 11, 6, 15) / 1000;

const budget = (remaining) => ({
  core: { remaining, limit: 5000, reset: RESET },
  graphql: { remaining: 5000, limit: 5000, reset: RESET },
});

// What `gh` prints for a call.
function answer(state, args) {
  const query = args.find((arg) => arg.startsWith("query="));
  if (query === `query=${PROBE_QUERY}`) {
    return probeAnswer(state);
  }
  return query?.includes("fragment Fields") ? detailAnswer(state, query) : [];
}

// The reads of a whole snapshot, as dod-guard's closure snapshot makes them.
function wholeReads(gh, rows) {
  for (let page = 0; page <= Math.floor(rows.length / 100); page += 1) {
    gh(["api", `users/o/projectsV2/1/items?page=${page}`]);
  }
  for (const { number } of rows) {
    for (const read of ["sub_issues", "comments", "dependencies/blocked_by"]) {
      gh(["api", `repos/${REPO}/issues/${number}/${read}`]);
    }
  }
  gh(["api", `repos/${REPO}/pulls?state=open`]);
  gh(["api", `repos/${REPO}/branches`]);
  gh(["search", "issues", "--label", "Effort 13"]);
}

const unreviewed = { pageInfo: { hasNextPage: false }, nodes: [] };
const pullOf = (number) => ({ number: 1000 + number, isCrossRepository: false, reviews: unreviewed });

export function github(rows) {
  const calls = [];
  const state = {
    issues: rows,
    changed: "2026-12-10T10:00:00Z",
    moved: "2026-12-10T10:00:00Z",
    pushed: "2026-12-10T09:00:00Z",
    clock: 0,
    pending: 0,
    remaining: 4000,
    now: MORNING,
  };
  const gh = (args) => {
    calls.push(args.join(" "));
    return JSON.stringify(answer(state, args));
  };
  const taken = [];
  const take = (options) => {
    taken.push(options);
    wholeReads(gh, state.issues);
    const read = snapshotOf(state.issues);
    writeFileSync(join(options.dir, "annotated.json"), JSON.stringify(read));
    return { read, pending: state.pending };
  };
  // dod-guard's annotate and plan read the file they are given and nothing on GitHub, so this makes no call.
  const annotate = (patched, { plan }) => ({ read: patched, pending: plan ? state.pending : null });
  const limits = () => {
    calls.push("api rate_limit");
    return budget(state.remaining);
  };
  const readPulls = (branch) => {
    gh(["api", "graphql", `branch=${branch}`]);
    const number = Number(/^codex\/(\d+)-/u.exec(branch)?.[1]);
    return state.issues.some((row) => row.number === number && row.pull) ? [pullOf(number)] : [];
  };
  return { calls, state, taken, seams: { gh, take, annotate, limits, readPulls, now: () => state.now } };
}

// The GitHub reads a fire made, its preflight's included, and none after: the calls are taken off `hub`.
export const readsOf = (hub) => PREFLIGHT_READS + hub.calls.splice(0).length;

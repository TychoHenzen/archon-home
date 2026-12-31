import { readFileSync } from "node:fs";
import process from "node:process";
import { followUpBody } from "../../../archon-pbi/scripts/testing/follow-up-body.mjs";

const ok = (stdout) => ({ status: 0, stdout: typeof stdout === "string" ? stdout : JSON.stringify(stdout), stderr: "" });
const PROJECT = { ownerLogin: "o", basePath: "users/o", number: 2, title: "p" };
const FIELDS = [
  { id: 2, node_id: "PVTSSF_status", name: "Status", options: [{ id: "aa", name: { raw: "Backlog" } }, { id: "dd", name: { raw: "Done" } }] },
];

export const comment = (id, body, association = "OWNER") => ({ id, author_association: association, created_at: "2026-12-10T10:00:00Z", body });

function makeState({ followed, comments, current }) {
  return {
    calls: [],
    posted: [],
    closed: [],
    statuses: [],
    followed,
    current,
    onIssue: new Map(Object.entries(comments).map(([issue, list]) => [Number(issue), [...list]])),
    nextId: 900,
  };
}

function runNodeCommand(command, args, state, failProject) {
  if (command !== process.execPath) return null;
  if (args.join(" ").includes("linked-project.mjs")) {
    return failProject ? { status: 1, stdout: "", stderr: "no linked project" } : ok({ project: PROJECT });
  }
  state.statuses.push(args.at(-2));
  return ok({});
}

function runIssueCommand(args, joined, state) {
  const live = /^issue view (\d+) --repo (\S+) --json state,body$/u.exec(joined);
  if (live) {
    const defaultIssue = { state: "OPEN", body: followUpBody({ first: "Follow-up of #200: the fix." }) };
    return ok(state.current[Number(live[1])] ?? defaultIssue);
  }
  const view = /^issue view (\d+) --repo (\S+) --json state,closedAt$/u.exec(joined);
  if (!view) return null;
  const found = state.followed[`${view[2]}#${view[1]}`];
  return found ? ok(found) : { status: 1, stdout: "", stderr: "issue not found" };
}

function runCommentCommand(args, joined, state) {
  if (joined.startsWith("api --paginate --slurp")) {
    const issue = Number(/issues\/(\d+)\/comments/u.exec(joined)[1]);
    return ok([state.onIssue.get(issue) ?? []]);
  }
  if (/^api -X POST repos\/\S+\/issues\/\d+\/comments --input /u.test(joined)) {
    const issue = Number(/issues\/(\d+)\/comments/u.exec(joined)[1]);
    const body = JSON.parse(readFileSync(args.at(-1), "utf8")).body;
    state.posted.push({ issue, body });
    state.onIssue.set(issue, [...(state.onIssue.get(issue) ?? []), comment(state.nextId++, body)]);
    return ok({ id: 1 });
  }
  if (!/^api --method PATCH repos\/\S+\/issues\/\d+ -f state=closed -f state_reason=completed$/u.test(joined)) return null;
  state.closed.push(Number(/issues\/(\d+)/u.exec(joined)[1]));
  return ok({});
}

function runProjectCommand(joined) {
  if (joined.startsWith("api graphql")) {
    const issue = { fullDatabaseId: "1", url: "u", projectItems: { nodes: [], pageInfo: { hasNextPage: false } } };
    return ok({ data: { repository: { issue } } });
  }
  if (joined.includes("/fields")) return ok(FIELDS);
  if (joined.startsWith("api -X POST users/o/projectsV2")) return ok({ id: 7 });
  return null;
}

// A fake GitHub for the follow-up queue's tests. `followed` maps an issue
// reference ("o/r#200") to what `gh issue view` says of it, and `comments`
// maps a follow-up's number to its comments. Every comment posted lands in
// `posted` and in the issue's comments, so a later read sees it, and every
// close lands in `closed`. `failProject` makes the Project writes fail.
export function fakeGitHub({ followed = {}, comments = {}, current = {}, failProject = false } = {}) {
  const state = makeState({ followed, comments, current });
  const run = (command, args) => {
    state.calls.push([command, ...args]);
    const joined = args.join(" ");
    const response = runNodeCommand(command, args, state, failProject)
      ?? runIssueCommand(args, joined, state)
      ?? runCommentCommand(args, joined, state)
      ?? runProjectCommand(joined);
    if (response) return response;
    throw new Error(`unexpected call: ${command} ${joined}`);
  };
  return {
    run,
    calls: state.calls,
    posted: state.posted,
    closed: state.closed,
    statuses: state.statuses,
    comments: (issue) => state.onIssue.get(issue) ?? [],
  };
}

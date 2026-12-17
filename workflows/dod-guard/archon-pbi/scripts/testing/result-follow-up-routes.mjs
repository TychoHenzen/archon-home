// The calls that result-follow-up-move.mjs makes to GitHub, and what each
// one gets back from result-follow-up-github.mjs's fake. A route is
// [does the call match, how it answers]; a call is { command, args, joined }.
import { readFileSync } from "node:fs";
import { FILED, ISSUE, PULL, REPOSITORY } from "./result-follow-up-bodies.mjs";

const ok = (reply) => ({ status: 0, stdout: typeof reply === "string" ? reply : JSON.stringify(reply), stderr: "" });
const PROJECT = { number: 2, ownerLogin: "o", basePath: "users/o" };
const FIELDS = [{ name: "Status", node_id: "F1", options: [{ id: "b1", name: "Backlog" }] }];
const NODE = { fullDatabaseId: 77, project: { number: 2, owner: { login: "o" } }, fieldValueByName: null };
const ITEMS = { nodes: [NODE], pageInfo: { hasNextPage: false } };
const ITEM = { data: { repository: { issue: { fullDatabaseId: 900, url: "u", projectItems: ITEMS } } } };

const issuePath = `repos/${REPOSITORY}/issues/${ISSUE}`;
const pullPath = `repos/${REPOSITORY}/pulls/${PULL}`;
const flag = ({ args }, name) => args[args.indexOf(name) + 1];
const sent = (call) => JSON.parse(readFileSync(flag(call, "--input"), "utf8")).body;

const exactly = (text) => (call) => call.joined === text;
const begins = (text) => (call) => call.joined.startsWith(text);
const runs = (script) => (call) => call.command === process.execPath && call.args[0].endsWith(script);

const refused = { status: 1, stdout: "", stderr: "HTTP 502" };

function filed(state, call, settings) {
  if (settings.failing.includes("create")) {
    return refused;
  }
  const body = readFileSync(flag(call, "--body-file"), "utf8").replace(/\n$/u, "");
  const number = FILED + state.filed.length;
  state.filed.push({ number, title: flag(call, "--title"), body });
  return ok(`https://github.com/${REPOSITORY}/issues/${number}\n`);
}

function noted(state, call, settings) {
  if (settings.failing.includes("note")) {
    return refused;
  }
  state.comments.push({ body: sent(call) });
  return ok({});
}

// The repository's issues, newest first, with the pull requests among them,
// as GitHub lists them. A filed follow-up shows at once, as it does there.
function listed(state) {
  return ok([...state.filed, ...state.others].toSorted((a, b) => b.number - a.number));
}

function edit(state, call, key) {
  state[`${key}Body`] = sent(call);
  state.edits.push(key);
  return ok({});
}

function linkedProject(state, call, settings) {
  return settings.project ? ok({ project: PROJECT }) : { status: 1, stdout: "", stderr: "no linked Project" };
}

function statusSet(state, { args }) {
  state.statuses.push({ status: args[5], item: args[6] });
  return ok("");
}

export const ROUTES = [
  [runs("linked-project.mjs"), linkedProject],
  [runs(""), statusSet],
  [exactly(`api ${issuePath}`), (state) => ok({ body: state.issueBody })],
  [exactly(`api ${pullPath}`), (state) => ok({ body: state.pullBody })],
  [begins(`api repos/${REPOSITORY}/issues?state=all`), listed],
  [begins(`api --paginate --slurp ${issuePath}/comments`), (state) => ok([state.comments])],
  [begins(`issue create --repo ${REPOSITORY}`), filed],
  [begins(`api -X POST ${issuePath}/comments`), noted],
  [begins(`api -X PATCH ${issuePath} `), (state, call) => edit(state, call, "issue")],
  [begins(`api -X PATCH ${pullPath} `), (state, call) => edit(state, call, "pull")],
  [begins("api graphql"), () => ok(ITEM)],
  [begins("api users/o/projectsV2/2/fields"), () => ok(FIELDS)],
];

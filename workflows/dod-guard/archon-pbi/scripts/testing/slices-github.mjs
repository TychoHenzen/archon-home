// GitHub as slices-file.mjs sees it: the issues of o/r with their bodies,
// states, comments, blockers and Project Statuses. The fake keeps what the
// script writes, so a test reads the board after a split, or after one that
// stopped. An issue's REST id is its number plus 1000.
import { readFileSync } from "node:fs";

export const REPO = "o/r";
export const LABELS = ["Prio 3 - Normal", "Effort 3 - Medium", "Effort 13 - Epic", "enhancement"];
const PROJECT = { number: 2, ownerLogin: "o", basePath: "users/o" };
const NAMES = ["Backlog", "Todo", "In Progress", "Done"];
const FIELDS = [{ name: "Status", node_id: "F1", options: NAMES.map((name) => ({ id: name, name })) }];

const ok = (reply) => ({ status: 0, stdout: typeof reply === "string" ? reply : JSON.stringify(reply), stderr: "" });
const flag = (args, name) => args[args.indexOf(name) + 1];
const sent = (args) => JSON.parse(readFileSync(flag(args, "--input"), "utf8")).body;
const idOf = (number) => number + 1000;

export function issueOf(number, fields = {}) {
  return {
    number,
    title: `Issue ${number}`,
    body: "",
    state: "open",
    comments: [],
    blockedBy: [],
    status: "Backlog",
    labels: [],
    ...fields,
  };
}

const shown = (issue) => ({
  ...issue,
  id: idOf(issue.number),
  repository_url: `https://api.github.com/repos/${REPO}`,
  sub_issues_summary: { total: issue.children ?? 0 },
});

function itemOf(issue) {
  const status = { name: issue.status };
  const node = {
    fullDatabaseId: issue.number,
    project: { number: 2, owner: { login: "o" } },
    fieldValueByName: status,
  };
  const projectItems = { nodes: [node], pageInfo: { hasNextPage: false } };
  return { data: { repository: { issue: { fullDatabaseId: idOf(issue.number), url: "u", projectItems } } } };
}

const PATCHED = { "state=closed": { state: "closed" }, "state_reason=not_planned": { state_reason: "not_planned" } };

function patched(issue, args) {
  if (args.includes("--input")) {
    issue.body = sent(args);
  }
  args.forEach((arg) => Object.assign(issue, PATCHED[arg] ?? {}));
  return ok({});
}

const blockersPath = new RegExp(`^repos/${REPO}/issues/(\\d+)/dependencies/blocked_by(?:/(\\d+))?`, "u");
const issuePath = new RegExp(`^repos/${REPO}/issues/(\\d+)(/comments)?(?:\\?|$)`, "u");

function blockers({ issues }, args, [, number, removed]) {
  const issue = issues.get(Number(number));
  if (removed !== undefined) {
    issue.blockedBy = issue.blockedBy.filter((one) => idOf(one) !== Number(removed));
    return ok("");
  }
  if (args.includes("POST")) {
    issue.blockedBy.push(Number(flag(args, "-F").replace("issue_id=", "")) - 1000);
    return ok({});
  }
  return ok([issue.blockedBy.map((one) => shown(issues.get(one)))]);
}

function oneIssue({ issues }, args, [, number, comments]) {
  const issue = issues.get(Number(number));
  if (args.includes("PATCH")) {
    return patched(issue, args);
  }
  if (comments === undefined) {
    return ok(shown(issue));
  }
  if (args.includes("POST")) {
    issue.comments.push({ id: issue.comments.length + 1, body: sent(args), author_association: "OWNER" });
    return ok({});
  }
  return ok([issue.comments]);
}

function listed({ issues }) {
  return ok(
    [...issues.values()]
      .filter(({ state }) => state === "open")
      .map(shown)
      .toSorted((a, b) => b.number - a.number),
  );
}

function api(state, args) {
  const path = args.find((arg) => /^(?:repos|users)\//u.test(arg)) ?? "";
  const blocked = blockersPath.exec(path);
  const one = issuePath.exec(path);
  if (blocked) {
    return blockers(state, args, blocked);
  }
  if (one) {
    return oneIssue(state, args, one);
  }
  if (args.includes("graphql")) {
    return ok(itemOf(state.issues.get(Number(flag(args, "-F").replace("number=", "")))));
  }
  const lists = {
    [`repos/${REPO}/issues?`]: () => listed(state),
    [`repos/${REPO}/labels?`]: () => ok([LABELS.map((name) => ({ name }))]),
    [`repos/${REPO}/git/matching-refs/`]: () => ok(state.branches.map((name) => ({ ref: `refs/heads/${name}` }))),
    "users/o/projectsV2/2/fields": () => ok(FIELDS),
  };
  const found = Object.keys(lists).find((start) => path.startsWith(start));
  if (found === undefined) {
    throw new Error(`unexpected call: gh ${args.join(" ")}`);
  }
  return lists[found]();
}

function created({ issues }, args) {
  const number = Math.max(...issues.keys()) + 1;
  const body = readFileSync(flag(args, "--body-file"), "utf8").replace(/\n$/u, "");
  const labels = args.filter((_, index) => args[index - 1] === "--label");
  issues.set(number, issueOf(number, { title: flag(args, "--title"), body, labels, status: null }));
  return ok(`https://github.com/${REPO}/issues/${number}\n`);
}

function script({ issues }, args) {
  if (args[0].endsWith("linked-project.mjs")) {
    return ok({ project: PROJECT });
  }
  issues.get(Number(args.at(-1))).status = args[5];
  return ok("");
}

const isWrite = (command, args) =>
  command === "gh"
    ? args.includes("create") || ["POST", "PATCH", "DELETE"].some((method) => args.includes(method))
    : args[0].endsWith("project-status.mjs");

// `stopAfter` lets that many writes through and refuses every later one, as a
// run that dies there would. `state.writes` counts the writes made.
export function fakeGitHub(issues, { branches = [], stopAfter = Infinity } = {}) {
  const state = { issues: new Map(issues.map((issue) => [issue.number, issue])), branches, writes: 0, stopAfter };
  const run = (command, args) => {
    if (isWrite(command, args)) {
      if (state.writes >= state.stopAfter) {
        return { status: 1, stdout: "", stderr: "HTTP 502" };
      }
      state.writes += 1;
    }
    if (command !== "gh") {
      return script(state, args);
    }
    return args[0] === "issue" ? created(state, args) : api(state, args);
  };
  return { run, state };
}

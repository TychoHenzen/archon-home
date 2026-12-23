// The GitHub reads and writes a split makes (slices-file.mjs). Every call goes
// through `run(command, args)`, which returns { status, stdout, stderr }.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ghJson, inStatus, linkedProject, readIssueItem, replyLine } from "../../archon-shared/scripts/backlog.mjs";
import { listComments } from "./discoveries.mjs";
import { unreleased } from "./slices-text.mjs";

const PAGE = 100;
const issuePath = ({ repository, issue }) => `repos/${repository}/issues/${issue}`;

function paged(run, endpoint, what) {
  return ghJson(run, ["api", "--paginate", "--slurp", `${endpoint}?per_page=${PAGE}`], what).flat();
}

export const readOne = (run, at) => ghJson(run, ["api", issuePath(at)], `reading #${at.issue}`);

export const labelNames = (run, repository) =>
  paged(run, `repos/${repository}/labels`, `reading ${repository}'s labels`).map(({ name }) => name);

export const blockersOf = (run, at) =>
  paged(run, `${issuePath(at)}/dependencies/blocked_by`, `reading #${at.issue}'s blockers`);

// The original with what decides whether it may be split.
export function readOriginal(run, at) {
  const { id, state, body, sub_issues_summary: children } = readOne(run, at);
  const comments = listComments(run, at.repository, at.issue);
  return { id, state, body: body ?? "", comments, children: children?.total ?? 0 };
}

// Why the original is already being delivered as one piece, or "".
export function startedAs(run, at) {
  const endpoint = `repos/${at.repository}/git/matching-refs/heads/codex/${at.issue}-`;
  const refs = ghJson(run, ["api", endpoint], "reading branches");
  if (refs.length > 0) {
    return `the branch ${refs[0].ref.replace("refs/heads/", "")} holds a build of it`;
  }
  const { item } = readIssueItem(run, { ...at, project: linkedProject(run, at.repository) });
  return item?.status === "In Progress" ? "its Project Status is In Progress" : "";
}

// The open issues an earlier split of `issue` filed and never released.
// ASSUMPTION: the issue list shows an issue the moment it is created, which a
// search does not, and a slice is always newer than its original.
export function leftoversOf(run, { repository, issue }) {
  const found = [];
  for (let page = 1; ; page += 1) {
    const query = `state=open&sort=created&direction=desc&per_page=${PAGE}&page=${page}`;
    const items = ghJson(run, ["api", `repos/${repository}/issues?${query}`], `listing ${repository}'s issues`);
    const marked = items.filter((item) => item.pull_request === undefined && unreleased(item.body)?.of === issue);
    found.push(...marked.map(({ number, body }) => ({ number, key: unreleased(body).key })));
    if (items.length < PAGE || items.at(-1).number <= issue) {
      return found;
    }
  }
}

function call(run, args, what) {
  const reply = run("gh", args);
  if (reply.status !== 0) {
    throw new Error(`${what} failed: ${replyLine(reply)}`);
  }
}

// Links the issue as blocked by each of `blockers` (REST ids) it is not
// linked behind yet.
export function blockBy(run, at, blockers) {
  const linked = new Set(blockersOf(run, at).map(({ id }) => id));
  for (const id of new Set(blockers)) {
    if (!linked.has(id)) {
      const args = ["api", "-X", "POST", `${issuePath(at)}/dependencies/blocked_by`, "-F", `issue_id=${id}`];
      call(run, args, `linking a blocker of #${at.issue}`);
    }
  }
}

export function unblock(run, at, id) {
  if (blockersOf(run, at).some((blocker) => blocker.id === id)) {
    const args = ["api", "-X", "DELETE", `${issuePath(at)}/dependencies/blocked_by/${id}`];
    call(run, args, `unlinking a blocker of #${at.issue}`);
  }
}

export function writeBody(run, { scratch, body, ...at }) {
  const file = join(scratch, "slice-body.json");
  writeFileSync(file, JSON.stringify({ body }));
  call(run, ["api", "-X", "PATCH", issuePath(at), "--input", file], `editing the body of #${at.issue}`);
}

// Closes a leftover as not planned and Done, the two states a queue reads as
// complete.
export function retire(run, at) {
  const fields = ["-f", "state=closed", "-f", "state_reason=not_planned"];
  call(run, ["api", "-X", "PATCH", issuePath(at), ...fields], `closing the leftover #${at.issue}`);
  inStatus(run, { ...at, project: linkedProject(run, at.repository), name: "Done" });
}

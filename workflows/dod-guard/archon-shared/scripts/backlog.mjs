// A Backlog issue on the repository's linked GitHub Project: the layout
// add-backlog-idea writes and refine-backlog-item reads, and the Project
// item set to Backlog. quick-pbi files the PBI its interview wrote this way,
// pbi-discovery-queue each discovery it keeps, and pbi-upkeep-queue each
// group of Dependabot alerts. The pbi queues' move (move.mjs) files a root in
// another repository this way and sets the root itself Done. Every GitHub call goes through
// `run(command, args)`, which returns { status, stdout, stderr }, so the
// tests drive it offline.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { dodGuardPath } from "./dod-guard.mjs";
import { outlastedRetries, retryingReads } from "./gh-read.mjs";
import { isPassingFailure } from "./retry-move.mjs";
import { shortageLine } from "./shortage.mjs";

// GitHub refuses a longer issue title or body.
const TITLE_LIMIT = 256;
const BODY_LIMIT = 65_536;
// add-backlog-idea's issue layout, which refine-backlog-item reads.
const SECTIONS = ["## Idea", "## Context", "## Open questions"];
const FENCE = /^\s*(```|~~~)/u;
const TOP_HEADING = /^#{1,2} /u;

export const firstLine = (text) =>
  String(text ?? "")
    .split("\n")
    .find((line) => line.trim() !== "")
    ?.trim() ?? "";

// A command that could not start says why only in `error`.
export const replyLine = (reply) =>
  firstLine(reply.stderr) || firstLine(reply.stdout) || reply.error?.message || `exit ${reply.status}`;

// What a move's error names: the line that says memory ran out, or else the
// reply's first line. The whole stderr goes on the error, because
// retry-move.mjs reads it there.
const causeOf = (reply) => shortageLine(reply.stderr) || replyLine(reply);
const failedWith = (reply, message) => Object.assign(new Error(message), { stderr: reply.stderr });

// The layout's sections found outside code fences, and the body with every
// other top-level heading demoted to ###, so it stays inside the section above
// it. A contract part headed ## would otherwise break the layout, and blocking
// on it would throw away the work that wrote it.
function layoutOf(text) {
  const headings = [];
  let fenced = false;
  const lines = text.split("\n").map((line) => {
    if (FENCE.test(line)) {
      fenced = !fenced;
      return line;
    }
    if (fenced || !TOP_HEADING.test(line)) {
      return line;
    }
    if (SECTIONS.includes(line.trim())) {
      headings.push(line.trim());
      return line;
    }
    return `###${line.slice(line.indexOf(" "))}`;
  });
  return { headings, body: lines.join("\n") };
}

// A Backlog item's text as an issue: line 1 is "# <title>", and the rest is
// the body. Text with no title or no ## Idea and ## Context gets a problem
// instead, because refinement looks for the contract under ## Context.
export function pbiIssue(text) {
  const [first = "", ...rest] = text.replace(/\r\n/gu, "\n").split("\n");
  const title = first.startsWith("# ") ? first.slice(2).trim() : "";
  const { headings, body } = layoutOf(rest.join("\n").trim());
  const checks = [
    [title === "", "the PBI does not start with a '# <title>' line"],
    [title.length > TITLE_LIMIT, `the title is ${title.length} characters, over GitHub's ${TITLE_LIMIT}`],
    [!(headings.includes("## Idea") && headings.includes("## Context")), "the PBI lacks its ## Idea or ## Context"],
    [body.length > BODY_LIMIT, `the body is ${body.length} characters, over GitHub's ${BODY_LIMIT}`],
  ];
  const broken = checks.find(([failed]) => failed);
  return { title, body, problem: broken ? broken[1] : "" };
}

export function ghJson(run, args, what) {
  const reply = run("gh", args);
  if (reply.status !== 0) {
    throw failedWith(reply, `${what} failed: ${causeOf(reply)}`);
  }
  return JSON.parse(reply.stdout);
}

// One `gh issue create`, which returns the new issue's number. The body goes
// in a file in `scratch`, because a long body passes Windows' command-line
// limit. `what` names the filing in the error.
export function createIssue(run, { repository, title, body, labels = [], scratch, what }) {
  const bodyFile = join(scratch, "issue-body.md");
  writeFileSync(bodyFile, `${body}\n`);
  const args = ["issue", "create", "--repo", repository, "--title", title, "--body-file", bodyFile];
  const reply = run("gh", [...args, ...labels.flatMap((label) => ["--label", label])]);
  const number = /\/issues\/(\d+)\s*$/u.exec(reply.stdout ?? "")?.[1];
  if (reply.status !== 0 || number === undefined) {
    throw new Error(`${what} failed: ${replyLine(reply)}`);
  }
  return Number(number);
}

// The repository's one linked Project, or a throw naming why there is none.
// The script only reads, so a passing GitHub failure runs it again. If every
// try failed that way, the throw says so and leaves the Project link alone,
// because GitHub never said whether there is one. `retry` holds test pauses.
export function linkedProject(run, repository, retry = {}) {
  const script = dodGuardPath("skills", "complete-pr", "scripts", "linked-project.mjs");
  const reply = retryingReads(run, retry)(process.execPath, [script, `--repository=${repository}`]);
  if (reply.status === 0) {
    return JSON.parse(reply.stdout).project;
  }
  const read = `the run looked up ${repository}'s linked GitHub Project`;
  const cause = causeOf(reply);
  const outlasted = outlastedRetries(reply, read, cause);
  if (outlasted) {
    throw failedWith(reply, outlasted);
  }
  // A shortage says nothing about the Project link, so the reason does not blame it.
  const unlinked = `${repository} has no single linked GitHub Project`;
  throw failedWith(reply, `${isPassingFailure(cause) ? `${read}, and that failed` : unlinked}: ${cause}`);
}

const ITEMS_QUERY = [
  "query($owner: String!, $name: String!, $number: Int!) {",
  "repository(owner: $owner, name: $name) { issue(number: $number) { fullDatabaseId url",
  "projectItems(first: 100) { nodes { fullDatabaseId project { number owner {",
  "... on User { login } ... on Organization { login } } }",
  'fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name } } }',
  "pageInfo { hasNextPage } } } } }",
].join(" ");

const inProject = (project) => (node) =>
  node?.project?.number === project.number &&
  String(node?.project?.owner?.login).toLowerCase() === project.ownerLogin.toLowerCase();

// The issue's own projectItems relation, in one GraphQL read. The REST items
// list pages unstably, so a row missing there would prove nothing. `item` is
// the issue's item in the linked Project, or null when it has none.
export function readIssueItem(run, { repository, issue, project }) {
  const [owner, name] = repository.split("/");
  const args = ["api", "graphql", "-f", `query=${ITEMS_QUERY}`, "-f", `owner=${owner}`, "-f", `name=${name}`];
  const reply = ghJson(run, [...args, "-F", `number=${issue}`], `reading #${issue}'s Project items`);
  const found = reply?.data?.repository?.issue;
  if (!found || reply.errors?.length) {
    throw new Error(`reading #${issue}'s Project items failed: ${JSON.stringify(reply.errors ?? "no such issue")}`);
  }
  if (found.projectItems.pageInfo.hasNextPage) {
    throw new Error(`#${issue} is on more than 100 Projects, so its item could not be read in one page`);
  }
  const mine = found.projectItems.nodes.filter(inProject(project));
  if (mine.length > 1) {
    throw new Error(`#${issue} has ${mine.length} items in Project ${project.number}`);
  }
  const item = mine[0] ? { itemId: String(mine[0].fullDatabaseId), status: mine[0].fieldValueByName?.name ?? null } : null;
  return { issueId: String(found.fullDatabaseId), url: found.url, item };
}

// One add over REST. A 422 "Content already exists" means the Project's
// auto-add got there first: the caller reads the item back.
function addToProject(run, { project, issueId }) {
  const endpoint = `${project.basePath}/projectsV2/${project.number}/items`;
  const reply = run("gh", ["api", "-X", "POST", endpoint, "-f", "type=Issue", "-F", `id=${issueId}`]);
  if (reply.status === 0) {
    return String(JSON.parse(reply.stdout).id);
  }
  if (/Content already exists/iu.test(`${reply.stderr}\n${reply.stdout}`)) {
    return null;
  }
  throw failedWith(reply, `adding the issue to Project ${project.number} failed: ${causeOf(reply)}`);
}

function statusOption(run, project, name) {
  const endpoint = `${project.basePath}/projectsV2/${project.number}/fields?per_page=100`;
  const fields = ghJson(run, ["api", endpoint], `reading Project ${project.number}'s fields`);
  const status = fields.filter((field) => String(field?.name).toLowerCase() === "status");
  const options = status.length === 1 ? (status[0].options ?? []) : [];
  const named = options.filter((option) => (option?.name?.raw ?? option?.name) === name);
  if (named.length !== 1) {
    throw new Error(`Project ${project.number} has no single Status field with one ${name} option`);
  }
  return { fieldNodeId: status[0].node_id, optionId: String(named[0].id) };
}

// project-status.mjs reads the item before it writes and again after, and
// fails unless the readback shows `name`.
function setStatus(run, { project, itemId, name }) {
  const { fieldNodeId, optionId } = statusOption(run, project, name);
  const script = dodGuardPath("skills", "complete-pr", "scripts", "project-status.mjs");
  const args = [script, project.ownerLogin, String(project.number), fieldNodeId, optionId, name, itemId];
  const reply = run(process.execPath, args);
  if (reply.status !== 0) {
    throw failedWith(reply, `setting item ${itemId} to ${name} failed: ${causeOf(reply)}`);
  }
}

// The issue's item in the linked Project, added when the issue has none.
function projectItemOf(run, target) {
  const read = readIssueItem(run, target);
  if (read.item !== null) {
    return { url: read.url, itemId: read.item.itemId };
  }
  const added = addToProject(run, { project: target.project, issueId: read.issueId });
  if (added !== null) {
    return { url: read.url, itemId: added };
  }
  const reread = readIssueItem(run, target);
  if (reread.item === null) {
    throw new Error(`Project ${target.project.number} said #${target.issue} is in it, but the issue has no item there`);
  }
  return { url: reread.url, itemId: reread.item.itemId };
}

// The issue put on the linked Project with Status `name`, added when it has
// no item there yet. Returns its URL.
export function inStatus(run, { repository, issue, project, name }) {
  const { url, itemId } = projectItemOf(run, { repository, issue, project });
  setStatus(run, { project, itemId, name });
  return url;
}

// An issue just filed, put on the linked Project in Backlog. Returns its URL.
// ASSUMPTION: a Status on an issue filed seconds ago came from a Project
// automation, not a person, so it is overwritten with Backlog.
export function inBacklog(run, target) {
  return inStatus(run, { ...target, name: "Backlog" });
}

// quick-pbi's filing step. The PBI the interview wrote becomes one issue on the
// repository's linked Project, in Backlog, or the issue the run was given is
// read there to decide whether it still needs refinement. Every GitHub call
// goes through `run(command, args)`, which returns { status, stdout, stderr },
// so the tests drive the whole step offline.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { dodGuardPath } from "../../archon-shared/scripts/dod-guard.mjs";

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

const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const replyLine = (reply) => firstLine(reply.stderr) || firstLine(reply.stdout) || `exit ${reply.status}`;

// The layout's sections found outside code fences, and the body with every
// other top-level heading demoted to ###, so it stays inside the section above
// it. A contract part headed ## would otherwise break the layout, and blocking
// on it would throw away the person's interview answers.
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

// The interview's pbi.md as an issue: line 1 is "# <title>", and the rest is
// the body. A file with no title or no ## Idea and ## Context gets a problem
// instead, because refinement looks for the contract under ## Context.
export function pbiIssue(text) {
  const [first = "", ...rest] = text.replace(/\r\n/gu, "\n").split("\n");
  const title = first.startsWith("# ") ? first.slice(2).trim() : "";
  const { headings, body } = layoutOf(rest.join("\n").trim());
  const checks = [
    [title === "", "pbi.md does not start with a '# <title>' line"],
    [title.length > TITLE_LIMIT, `the title is ${title.length} characters, over GitHub's ${TITLE_LIMIT}`],
    [!(headings.includes("## Idea") && headings.includes("## Context")), "pbi.md lacks its ## Idea or ## Context"],
    [body.length > BODY_LIMIT, `the body is ${body.length} characters, over GitHub's ${BODY_LIMIT}`],
  ];
  const broken = checks.find(([failed]) => failed);
  return { title, body, problem: broken ? broken[1] : "" };
}

export function pbiProblem(path) {
  if (!(existsSync(path) && readFileSync(path, "utf8").trim() !== "")) {
    return "it wrote no PBI file";
  }
  return pbiIssue(readFileSync(path, "utf8")).problem;
}

function ghJson(run, args, what) {
  const reply = run("gh", args);
  if (reply.status !== 0) {
    throw new Error(`${what} failed: ${replyLine(reply)}`);
  }
  return JSON.parse(reply.stdout);
}

// The repository's one linked Project, or a throw naming why there is none.
export function linkedProject(run, repository) {
  const script = dodGuardPath("skills", "complete-pr", "scripts", "linked-project.mjs");
  const reply = run(process.execPath, [script, `--repository=${repository}`]);
  if (reply.status !== 0) {
    throw new Error(`${repository} has no single linked GitHub Project: ${replyLine(reply)}`);
  }
  return JSON.parse(reply.stdout).project;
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
  throw new Error(`adding the issue to Project ${project.number} failed: ${replyLine(reply)}`);
}

function backlogOption(run, project) {
  const endpoint = `${project.basePath}/projectsV2/${project.number}/fields?per_page=100`;
  const fields = ghJson(run, ["api", endpoint], `reading Project ${project.number}'s fields`);
  const status = fields.filter((field) => String(field?.name).toLowerCase() === "status");
  const options = status.length === 1 ? (status[0].options ?? []) : [];
  const backlog = options.filter((option) => (option?.name?.raw ?? option?.name) === "Backlog");
  if (backlog.length !== 1) {
    throw new Error(`Project ${project.number} has no single Status field with one Backlog option`);
  }
  return { fieldNodeId: status[0].node_id, optionId: String(backlog[0].id) };
}

// project-status.mjs reads the item before it writes and again after, and
// fails unless the readback shows Backlog.
function setBacklog(run, { project, itemId }) {
  const { fieldNodeId, optionId } = backlogOption(run, project);
  const script = dodGuardPath("skills", "complete-pr", "scripts", "project-status.mjs");
  const args = [script, project.ownerLogin, String(project.number), fieldNodeId, optionId, "Backlog", itemId];
  const reply = run(process.execPath, args);
  if (reply.status !== 0) {
    throw new Error(`setting item ${itemId} to Backlog failed: ${replyLine(reply)}`);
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

function createIssue(run, { dir, repository, pbi }) {
  const bodyFile = join(dir, "issue-body.md");
  writeFileSync(bodyFile, `${pbi.body}\n`);
  const reply = run("gh", ["issue", "create", "--repo", repository, "--title", pbi.title, "--body-file", bodyFile]);
  const number = /\/issues\/(\d+)\s*$/u.exec(reply.stdout ?? "")?.[1];
  if (reply.status !== 0 || number === undefined) {
    throw new Error(`creating the issue failed: ${replyLine(reply)}`);
  }
  return Number(number);
}

// After a create that died before its record was written, the only trace is
// an open issue with the title. Several such issues cannot be told apart.
function findCreated(run, { repository, title }) {
  const search = `${title.replaceAll('"', "")} in:title`;
  const args = ["issue", "list", "--repo", repository, "--search", search, "--state", "open", "--limit", "100"];
  const listed = ghJson(run, [...args, "--json", "number,title"], "looking for an issue an earlier attempt created");
  const key = title.trim().toLowerCase();
  const same = listed.filter((issue) => String(issue.title).trim().toLowerCase() === key);
  if (same.length > 1) {
    throw new Error(`an earlier attempt may have created "${title}", and ${same.length} open issues carry that title`);
  }
  return same[0]?.number ?? null;
}

export const createdOf = (dir) => join(dir, "created.json");

// A run files at most one issue. The record is written before the create and
// completed after it, so a resumed run reuses the issue, and a create that died
// without completing the record is looked up by title instead of sent again.
function fileOnce(run, { dir, repository, pbi }) {
  const record = existsSync(createdOf(dir)) ? JSON.parse(readFileSync(createdOf(dir), "utf8")) : null;
  let issue = record?.issue ?? null;
  if (issue === null && record !== null) {
    issue = findCreated(run, { repository, title: record.title });
  }
  if (issue === null) {
    writeJson(createdOf(dir), { title: pbi.title, issue: null });
    issue = createIssue(run, { dir, repository, pbi });
  }
  writeJson(createdOf(dir), { title: record?.title ?? pbi.title, issue });
  return issue;
}

// An issue the run was given must already be on the Project. Only its Status
// decides whether a person refines it first.
function readGiven(run, { repository, issue, project }) {
  const { url, item } = readIssueItem(run, { repository, issue, project });
  if (item === null) {
    return { state: "failed", issue, refine: false, url, reason: `#${issue} is not on Project ${project.number}` };
  }
  // ASSUMPTION: an item with no Status is an unrefined idea, the same as Backlog.
  const refine = item.status === null || item.status === "Backlog";
  const status = item.status ?? "no Status";
  const reason = refine ? `#${issue} is in ${status}, so it is refined first` : `#${issue} is in ${status}`;
  return { state: "given", issue, refine, url, reason };
}

// The run's issue: the given one, or the PBI filed in Backlog. `interview` is
// the interview's settled record, or null when it left none.
export function fileStep(run, { dir, repository, given, interview }) {
  if (given === "" && interview?.state !== "done") {
    return { state: "skipped", issue: null, refine: false, url: "", reason: "the interview did not settle" };
  }
  const project = linkedProject(run, repository);
  if (given !== "") {
    return readGiven(run, { repository, issue: Number(given), project });
  }
  const pbi = pbiIssue(readFileSync(join(dir, "pbi.md"), "utf8"));
  if (pbi.problem !== "") {
    return { state: "failed", issue: null, refine: false, url: "", reason: pbi.problem };
  }
  const issue = fileOnce(run, { dir, repository, pbi });
  const { url, itemId } = projectItemOf(run, { repository, issue, project });
  // ASSUMPTION: a Status on an issue filed seconds ago came from a Project
  // automation, not a person, so it is overwritten with Backlog.
  setBacklog(run, { project, itemId });
  return { state: "filed", issue, refine: true, url, reason: `filed as #${issue} in Backlog` };
}

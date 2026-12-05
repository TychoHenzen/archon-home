// quick-pbi's filing step. The PBI the interview wrote becomes one issue on the
// repository's linked Project, in Backlog, or the issue the run was given is
// read there to decide whether it still needs refinement. Every GitHub call
// goes through `run(command, args)`, which returns { status, stdout, stderr },
// so the tests drive the whole step offline.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { flowOf } from "../../archon-pbi/scripts/spec.mjs";
import {
  createIssue,
  ghJson,
  inBacklog,
  linkedProject,
  pbiIssue,
  readIssueItem,
} from "../../archon-shared/scripts/backlog.mjs";

const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

export const TRIGGERS = join(homedir(), ".archon", "triggers");

// The flow the repository's refine queue runs: the `flow` input of its Archon
// trigger binding, or "plan", that input's default, when the repository has no
// refine binding. In a spec repository the refine queue writes the issue's
// spec and asks the owner to approve its examples, and only a spec build
// passes the render gate, so quick-pbi leaves the refinement to that queue.
// A binding file that cannot be read stops the run instead of being skipped,
// because skipping it would refine a spec repository's issue with step plans.
export function refineFlowOf(repository, triggersDir = TRIGGERS) {
  if (!existsSync(triggersDir)) {
    return "plan";
  }
  const resource = `pbi:github.com/${repository}:refine`.toLowerCase();
  for (const name of readdirSync(triggersDir).filter((file) => file.endsWith(".json")).sort()) {
    let binding;
    try {
      binding = JSON.parse(readFileSync(join(triggersDir, name), "utf8")).binding ?? {};
    } catch (error) {
      throw new Error(`the trigger binding ${name} cannot be read: ${error.message}`);
    }
    if (String(binding.resource ?? "").toLowerCase() === resource) {
      return flowOf(binding.launch?.inputs?.flow);
    }
  }
  return "plan";
}

const SPEC_HANDOFF = "the refine queue writes its spec and asks you to approve its examples";

export function pbiProblem(path) {
  if (!(existsSync(path) && readFileSync(path, "utf8").trim() !== "")) {
    return "it wrote no PBI file";
  }
  return pbiIssue(readFileSync(path, "utf8")).problem;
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
    const { title, body } = pbi;
    issue = createIssue(run, { repository, title, body, scratch: dir, what: "creating the issue" });
  }
  writeJson(createdOf(dir), { title: record?.title ?? pbi.title, issue });
  return issue;
}

// An issue the run was given must already be on the Project. Its Status
// decides whether it is refined first, and the repository's refine flow
// decides who refines it: the person on hand, or the spec refine queue.
function readGiven(run, { repository, issue, project, flow }) {
  const { url, item } = readIssueItem(run, { repository, issue, project });
  if (item === null) {
    return { state: "failed", issue, refine: false, url, reason: `#${issue} is not on Project ${project.number}` };
  }
  // ASSUMPTION: an item with no Status is an unrefined idea, the same as Backlog.
  const unrefined = item.status === null || item.status === "Backlog";
  const status = item.status ?? "no Status";
  if (!unrefined) {
    return { state: "given", issue, refine: false, url, reason: `#${issue} is in ${status}` };
  }
  if (flow === "spec") {
    return { state: "given", issue, refine: false, url, reason: `#${issue} is in ${status}, so ${SPEC_HANDOFF}` };
  }
  return { state: "given", issue, refine: true, url, reason: `#${issue} is in ${status}, so it is refined first` };
}

// The run's issue: the given one, or the PBI filed in Backlog. `interview` is
// the interview's settled record, or null when it left none. `flow` is the
// repository's refine flow (refineFlowOf): in a spec repository the run never
// refines the issue itself.
export function fileStep(run, { dir, repository, given, interview, flow = "plan" }) {
  if (given === "" && interview?.state !== "done") {
    return { state: "skipped", issue: null, refine: false, url: "", reason: "the interview did not settle" };
  }
  const project = linkedProject(run, repository);
  if (given !== "") {
    return readGiven(run, { repository, issue: Number(given), project, flow });
  }
  const pbi = pbiIssue(readFileSync(join(dir, "pbi.md"), "utf8"));
  if (pbi.problem !== "") {
    return { state: "failed", issue: null, refine: false, url: "", reason: pbi.problem };
  }
  const issue = fileOnce(run, { dir, repository, pbi });
  const url = inBacklog(run, { repository, issue, project });
  if (flow === "spec") {
    return { state: "filed", issue, refine: false, url, reason: `filed as #${issue} in Backlog, where ${SPEC_HANDOFF}` };
  }
  return { state: "filed", issue, refine: true, url, reason: `filed as #${issue} in Backlog` };
}

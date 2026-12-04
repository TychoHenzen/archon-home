// The repository's other open roots, as refine-spec reads them before it
// writes a spec (archon-pbi-step/commands/refine-spec.md, "Other open
// issues"): one short entry per root, enough for the session to tell which
// ones to read in full. It reads the snapshot that pbi-step's route took
// just before the step, so it makes no GitHub request of its own.
//
// Each entry says whether work on the root has started and why the queues
// hold it, because refine-spec may name an older root in a supersedes record
// only while nothing has started on it and no other root's record names it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { classify } from "./queue.mjs";

// ASSUMPTION: about 240 characters of a body tell the session whether to
// read the rest; write-off held some 30 open roots on 2026-12-04, so the
// whole list stays near 12,000 characters.
const GIST = 240;
const REASON = 200;

const oneLine = (text) => String(text ?? "").replace(/\s+/gu, " ").trim();

function clip(text, limit) {
  const line = oneLine(text);
  if (line.length <= limit) {
    return line;
  }
  const cut = line.slice(0, limit);
  const space = cut.lastIndexOf(" ");
  return `${space > limit / 2 ? cut.slice(0, space) : cut}...`;
}

// A spec body's `## Goal` section, or else the opening prose of the body,
// without its headings, comments and quote marks (a spec quotes the request
// it was written from).
export function gistOf(body) {
  const text = String(body ?? "").replace(/\r\n/gu, "\n");
  const goal = /^## Goal[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/mu.exec(text);
  if (goal && oneLine(goal[1]) !== "") {
    return clip(goal[1], GIST);
  }
  const prose = text
    .split("\n")
    .map((line) => line.replace(/^\s*>\s?/u, ""))
    .filter((line) => !/^\s*(#|<!--)/u.test(line));
  return clip(prose.join(" "), GIST);
}

const reference = (repository) => (blocker) =>
  blocker?.repository === repository ? `#${blocker?.number}` : `${blocker?.repository}#${blocker?.number}`;

// Whether anyone has started to deliver the root: In Progress, a codex/<n>-
// branch, or a pull request linked on the Project. refine-spec supersedes
// none of those, because the queues would then hold work under way.
function started({ projectStatus, rootIssueNumber }, item, branches) {
  if (projectStatus === "In Progress") {
    return "In Progress";
  }
  const branch = branches.find(({ name }) => String(name).startsWith(`codex/${rootIssueNumber}-`));
  if (branch) {
    return `branch ${branch.name}`;
  }
  const linked = item?.fields?.find(({ name }) => name === "Linked pull requests")?.value ?? [];
  return linked.length > 0 ? `pull request ${linked.map(({ number }) => `#${number}`).join(", ")}` : "";
}

// `taken` is the annotated snapshot (queue.mjs snapshot), `classified` its
// classification. Every open root but `issue` itself, oldest first.
export function otherIssues(taken, classified, issue) {
  const { repository } = taken;
  const issues = new Map(taken.issues.map((found) => [found.number, found]));
  const items = new Map(taken.items.map((found) => [found.content?.number, found]));
  return classified.groups
    .filter((group) => group.rootIssueNumber !== issue && group.kind !== "complete")
    .filter((group) => issues.get(group.rootIssueNumber)?.state === "open")
    .sort((a, b) => a.rootIssueNumber - b.rootIssueNumber)
    .map((group) => {
      const found = issues.get(group.rootIssueNumber);
      return {
        number: group.rootIssueNumber,
        status: group.projectStatus,
        title: oneLine(found.title),
        gist: gistOf(found.body),
        started: started(group, items.get(group.rootIssueNumber), taken.branches ?? []),
        subIssues: (found.children ?? []).length,
        blockedBy: (found.blockedBy ?? []).map(reference(repository)),
        held: group.kind === "hold" ? group.reasons.map((reason) => clip(reason, REASON)) : [],
      };
    });
}

function issueOf(value) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    throw new Error(`--issue must be an issue number, not ${value}`);
  }
  return number;
}

// `dir` is the folder pbi-step's route snapshots into, $ARTIFACTS_DIR/pbi.
function list({ dir, issue }) {
  const taken = JSON.parse(readFileSync(join(dir, "annotated.json"), "utf8"));
  const number = issueOf(issue);
  const classified = classify(taken, { flow: "spec", repository: taken.repository });
  return JSON.stringify({ repository: taken.repository, issue: number, others: otherIssues(taken, classified, number) });
}

runCli({
  url: import.meta.url,
  name: "others.mjs",
  required: ["dir", "issue"],
  commands: { list },
});

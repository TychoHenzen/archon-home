// The repository's other open roots, as refine-spec reads them before it
// writes a spec (archon-pbi-step/commands/refine-spec.md, "Other open
// issues"): one short entry per root, enough for the session to tell which
// ones to read in full. It reads the snapshot that pbi-step's route took
// just before the step, so it makes no GitHub request of its own.
//
// refine-spec may name an older root in a supersedes record only while
// nothing has started on it and no other root's record names it, and may
// link a blocker only when that makes no two roots wait for each other, so
// the list carries each of those facts read straight from the snapshot.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { lineup } from "./ahead.mjs";
import { issueOf } from "./pbi-io.mjs";
import { classify } from "./queue.mjs";
import { unreleased } from "./slices-text.mjs";

const { indexSnapshot } = await importDodGuard("lib", "closure-index.mjs");
const { rootsNaming, supersedesRecords } = await importDodGuard("lib", "supersedes-record.mjs");

// ASSUMPTION: about 240 characters of a body tell the session whether to
// read the rest; write-off held some 30 open roots on 2026-12-04, so the
// whole list stays near 12,000 characters.
const GIST = 240;
const REASON = 200;

const oneLine = (text) => String(text ?? "").replace(/\s+/gu, " ").trim();
// The classifier reads a state in any case, so this does too.
const isOpen = (found) => String(found?.state ?? "").toLowerCase() === "open";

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

// The top of an issue's parent chain within the repository: the root the
// queues hold together with all its sub-issues.
function rootFinder(taken) {
  const issues = new Map(taken.issues.map((found) => [found.number, found]));
  return (number) => {
    let current = number;
    const seen = new Set();
    while (!seen.has(current)) {
      seen.add(current);
      const parent = issues.get(current)?.parent;
      if (!parent || parent.repository !== taken.repository || !issues.has(parent.number)) {
        return current;
      }
      current = parent.number;
    }
    return current;
  };
}

const openBlockers = (found, repository) =>
  (found.blockedBy ?? []).filter(
    (blocker) => blocker?.repository === repository && String(blocker?.state ?? "").toLowerCase() !== "closed",
  );

// For each root that holds others back, the roots that wait on it.
function waitersByRoot(taken, rootOf) {
  const waiters = new Map();
  for (const found of taken.issues.filter(isOpen)) {
    for (const blocker of openBlockers(found, taken.repository)) {
      const target = rootOf(blocker.number);
      waiters.set(target, (waiters.get(target) ?? new Set()).add(rootOf(found.number)));
    }
  }
  return waiters;
}

// Every root that waits on `issue`, directly or through other roots: the
// classifier holds a root while any of its issues has an open blocker, so
// linking `issue` as blocked by one of these would make the two wait for
// each other for good. Sorted by number.
export function waitingOn(taken, issue) {
  const rootOf = rootFinder(taken);
  const waiters = waitersByRoot(taken, rootOf);
  const start = rootOf(issue);
  const reached = new Set([start]);
  const pending = [start];
  while (pending.length > 0) {
    for (const waiter of waiters.get(pending.pop()) ?? []) {
      if (!reached.has(waiter)) {
        reached.add(waiter);
        pending.push(waiter);
      }
    }
  }
  reached.delete(start);
  return [...reached].sort((a, b) => a - b);
}

// `taken` is the annotated snapshot (queue.mjs snapshot), `classified` its
// classification. Every open root but `issue` itself, oldest first.
// `supersededBy` reads the records themselves, because the classifier names
// only its first reason to hold a root, and a park comes before them: an
// issue waiting on the owner's answers would hide that a root replaces it.
// A slice of a split that stopped halfway is left out: it is no request of its
// own, and the next split of its original keeps or closes it (slices-file.mjs).
export function otherIssues(taken, classified, issue) {
  const { repository } = taken;
  const issues = new Map(taken.issues.map((found) => [found.number, found]));
  const items = new Map(taken.items.map((found) => [found.content?.number, found]));
  const { roots } = supersedesRecords(indexSnapshot(taken));
  const line = lineup(taken);
  return classified.groups
    .filter((group) => group.rootIssueNumber !== issue && group.kind !== "complete")
    .filter((group) => isOpen(issues.get(group.rootIssueNumber)))
    .filter((group) => unreleased(issues.get(group.rootIssueNumber).body) === null)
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
        supersededBy: rootsNaming(roots, group.rootIssueNumber).sort((a, b) => a - b),
        // Whether the build queue can take its work next (ahead.mjs). A
        // spec linked behind a root where this is false waits, unasked,
        // until it is true (questions.mjs specGate).
        nextToBuild: line.nextToBuild(group.rootIssueNumber),
        held: group.kind === "hold" ? group.reasons.map((reason) => clip(reason, REASON)) : [],
      };
    });
}

// `dir` is the folder pbi-step's route snapshots into, $ARTIFACTS_DIR/pbi.
function list({ dir, issue }) {
  const number = issueOf(issue);
  const taken = JSON.parse(readFileSync(join(dir, "annotated.json"), "utf8"));
  const classified = classify(taken, { flow: "spec", repository: taken.repository });
  return JSON.stringify({
    repository: taken.repository,
    issue: number,
    waitingOnThis: waitingOn(taken, number),
    others: otherIssues(taken, classified, number),
  });
}

runCli({
  url: import.meta.url,
  name: "others.mjs",
  required: ["dir", "issue"],
  commands: { list },
});

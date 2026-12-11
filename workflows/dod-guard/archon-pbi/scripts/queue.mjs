// What a queue reads before it decides: the Project snapshot dod-guard's
// closure script takes, the classifier's groups, each In Progress root's
// merge readiness, and whether another run of the same queue is working.
// route.mjs decides from what this returns.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { dodGuardPath, importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { ghLimits, withinBudget } from "../../archon-shared/scripts/gh-budget.mjs";
import { serverFailed, serverFailure } from "../../archon-shared/scripts/gh-read.mjs";
import { lineup } from "./ahead.mjs";
import { awaitedOf } from "./ask.mjs";
import { inTime, OutOfTime, timeoutFor } from "./deadline.mjs";
import { discoveryFiled } from "./discoveries.mjs";
import { epicGroup, readEpics } from "./epic.mjs";
import { ghPulls, readiness } from "./ready.mjs";
import { planOfPark } from "./reask.mjs";
import { buildOf, flowOf, isSpecQuestion, rootFlow, specGroup } from "./spec.mjs";
import { PROFILES } from "./tdd.mjs";

const { classifyQueue } = await importDodGuard("lib", "queue-classifier.mjs");
const { localDate } = await importDodGuard("lib", "friction-log.mjs");
const { parkedRecords } = await importDodGuard("lib", "parked-record.mjs");
const { structuredMarkers } = await importDodGuard("skills", "complete-pr", "scripts", "lib", "ordinary-evidence.mjs");

const CLOSURE = dodGuardPath("skills", "complete-pr", "scripts", "closure.mjs");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

// closure.mjs writes to stderr only when it fails, and then one line that
// names the failed read, such as "closure snapshot failed: closure snapshot
// read failed: graphql repository.projectsV2: gh: HTTP 504". Its snapshot
// asks each read again after a 502, 503 or 504 (dod-guard's
// snapshot-retry.mjs), so a snapshot that still fails with one gave up on
// GitHub's server, and the error says so with that line. Every other failure
// throws execFileSync's own error, which carries the same line. The other
// commands read the saved snapshot or write, so their failures are left
// alone. A pick passes its `deadline` (deadline.mjs): no command starts after
// it, and one still running then is stopped and throws OutOfTime. `run` is
// the tests' seam.
export function closure(args, run = execFileSync, deadline = null) {
  const timeout = timeoutFor(deadline);
  try {
    return run(process.execPath, [CLOSURE, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout });
  } catch (error) {
    if (deadline !== null && error?.code === "ETIMEDOUT") {
      throw new OutOfTime(deadline, { cause: error });
    }
    const status = args[0] === "snapshot" ? serverFailure(error) : "";
    if (!status) {
      throw error;
    }
    const said = String(error.stderr).trim().split("\n")[0];
    throw new Error(serverFailed(status, "the closure snapshot read the Project", said), { cause: error });
  }
}

// The closure's own report goes to the run's log, not to the node's output.
function logged(args, run, deadline) {
  process.stderr.write(closure(args, run, deadline));
}

// The merge queue alone applies the closure plan: it closes delivered issues
// and sets them Done, even ones merged by hand, so only one queue ever writes
// it. The other queues read the same snapshot and leave it alone, and so does
// a run told not to write (`apply` false). It throws BudgetShort when GitHub's
// API budget is too low to take it (gh-budget.mjs).
export function snapshot(options) {
  return withinBudget(() => takeSnapshot(options));
}

// What a queue reads GitHub through: closure()'s runner for the closure
// commands, the API budget, the open epics, and an In Progress root's pull
// requests. The tests stand in for GitHub with reads of their own.
const GITHUB = { run: execFileSync, limits: ghLimits, epics: readEpics, pulls: ghPulls };

// A pick's `deadline` bounds every read here, and a merge queue pick that runs
// out of time after its apply keeps what the apply did: the next tick reads
// GitHub again before it acts.
function takeSnapshot({ queue, repository, dir, apply = true, deadline = null }, { run, epics } = GITHUB) {
  const taken = join(dir, "snapshot.json");
  logged(["snapshot", `--repository=${repository}`, `--output=${taken}`], run, deadline);
  if (queue === "merge" && apply) {
    const { closes, statusRepairs } = JSON.parse(closure(["plan", `--snapshot=${taken}`], run, deadline));
    if (closes.length + statusRepairs.length > 0) {
      logged(["apply", `--snapshot=${taken}`], run, deadline);
      logged(["snapshot", `--repository=${repository}`, `--output=${taken}`], run, deadline);
    }
  }
  const annotated = join(dir, "annotated.json");
  logged(["annotate", `--snapshot=${taken}`, `--output=${annotated}`], run, deadline);
  // The open epics go into the saved snapshot, so every later reader of it
  // (others.mjs, the ledger, the route step) classifies them the same way.
  inTime(deadline);
  const read = { ...readJson(annotated), epics: epics(repository) };
  writeFileSync(annotated, `${JSON.stringify(read, null, 2)}\n`);
  return read;
}

const ownBranch = (number) => ({ name }) => String(name).startsWith(`codex/${number}-`);

// Whether the root's own unfinished branch is all that holds it. The
// classifier stops at that branch and never reads the root's blockers or its
// refinement, so the root is classified again without the branch and read
// the way every other group is (`summarize`): it must then be eligible. The
// raw classifier faults every spec body for the plan records it never has,
// so only specGroup can find a spec root eligible. Write-off #65 was held on
// 2026-12-03 because this check read the raw classifier: its build stopped,
// refinement moved it back to Todo, and every Todo root waited behind it.
function onlyItsBranch(taken, today, number, summarize) {
  const without = { ...taken, branches: taken.branches.filter((branch) => !ownBranch(number)(branch)) };
  const group = classifyQueue(without, { today }).groups.find(({ rootIssueNumber }) => rootIssueNumber === number);
  return group !== undefined && summarize(group).kind === "eligible";
}

// Whether submit-draft-pr and complete-pr will treat the root as structured:
// step-plan records in its body, or a step plan or handoff comment by anyone
// (dod-guard's own test, so the build the queue picks and the path those
// skills take never disagree). A root with sub-issues counts too, by the
// classifier's own `hasChildren`, because complete-pr's ordinary path
// delivers one issue with no children and would refuse a spec build's pull
// request for it.
function structuredRoot(root) {
  const issue = root?.issue ?? {};
  return (
    root?.hasChildren === true ||
    structuredMarkers({ issueNumber: root?.issueNumber, issue, comments: issue.comments ?? [] }).length > 0
  );
}

// Whether the root is parked on the owner's spec questions, asked through
// Archon or on the issue itself (reask.mjs reads both parks the same way).
function awaitingAnswers(root) {
  return parkedRecords(root?.issue?.comments ?? []).some((park) => {
    const plan = planOfPark(park);
    return plan.act === "ask" && isSpecQuestion(plan.question);
  });
}

// One classifier group cut to what route.mjs reads, all but `unfinishedTodo`
// and `inFlight`.
// `status` is the decision's, which a held root has none of; `projectStatus`
// is the root's Status field on the Project, which every root has. With
// `flow` "spec", a spec body that lacks only the step-plan records is no
// refinement fault (spec.mjs specGroup).
function summarizer({ flow, repository, epics, states }) {
  const spec = flowOf(flow) === "spec";
  const profiled = Object.hasOwn(PROFILES, repository);
  return ({ rootIssueNumber, order, decision, records }) => {
    const root = (records ?? []).find(({ issueNumber }) => issueNumber === rootIssueNumber);
    const structured = structuredRoot(root);
    const group = {
      rootIssueNumber,
      order,
      kind: decision.kind,
      status: decision.status ?? null,
      projectStatus: root?.projectStatus ?? null,
      reasons: decision.reasons,
      unfinishedBranch: decision.unfinishedBranch === true,
      openPullRequest: decision.openPullRequest === true,
      // The issue decides the build, not the flow (spec.mjs buildOf): a
      // root refined on the plan path keeps its step plans after a binding
      // moves to the spec flow, and a root the render gate held takes the
      // plain build.
      build: buildOf({ body: root?.issue?.body, structured, profiled, comments: root?.issue?.comments }),
      // The flow this root's refinement takes (spec.mjs rootFlow).
      flow: rootFlow(flow, structured),
      awaitingAnswers: awaitingAnswers(root),
      // Whether pbi-discovery-queue filed the root, by the marker it leaves
      // (discoveries.mjs discoveryFiled); the build queue takes it last.
      discovered: discoveryFiled(root?.issue?.body),
    };
    const split = { comments: root?.issue?.comments ?? [], states };
    return epicGroup(spec ? specGroup(group, root?.issue, structured) : group, epics, split);
  };
}

// The root's own delivery branch when the root is work in flight: the branch
// is pushed with no pull request, and the root waits, held or sent back to
// refinement for any reason, a park on the owner's question included. The
// classifier marks only a Todo or Backlog root held by its branch
// (`unfinishedBranch`): its parked decision comes first and says nothing of
// the branch, so a root parked in the middle of its build held no new work
// back. On 2026-12-01 to 2026-12-03 that left write-off #64, #66, #67 and #68
// half built on four branches, as the build queue started each next Todo root.
// ASSUMPTION: the snapshot lists each branch's name and pull request, not its
// commits, so a pushed branch counts as one with commits, as dod-guard's
// branchReasons counts it.
// A closed root is never in flight: no queue takes a closed issue, so nothing
// would ever end its hold. On 2026-12-06 dod-guard #1317 and #1318 were
// closed by hand once #1379 had delivered them, their own branches stayed
// pushed, and the build queue started none of nine ready Todo roots for 15
// hours. `closed` is whether the root issue is closed.
function inFlightBranch({ rootIssueNumber, kind }, branches, closed) {
  if (closed || (kind !== "hold" && kind !== "needs-refinement")) {
    return "";
  }
  const own = branches.find((branch) => ownBranch(rootIssueNumber)(branch) && branch.openPullRequest !== true);
  return own ? String(own.name) : "";
}

// Whether the root's newest park is a question for the owner, asked through
// Archon or on the issue itself (reask.mjs planOfPark). Only the owner's
// answer ends such a wait, so the build queue starts one more Todo root
// beside it (route.mjs heldByFlight).
function asksOwner(root) {
  const park = parkedRecords(root?.issue?.comments ?? []).at(-1);
  return park !== undefined && planOfPark(park).act === "ask";
}

const WAITED = /^(?:([\w.-]+\/[\w.-]+))?#(\d+)$/u;

// The issues of this repository that a root in flight waits for: its open
// blockers, the issue its newest park waits for (ask.mjs waitPark), and in
// turn everything those wait for (ahead.mjs waitsOn). The build and refine
// queues still start these (route.mjs startable), because holding them back
// as well would leave the root waiting on work that never starts, and that
// holds for a blocker's own blocker as much as for the blocker.
function awaitedBy(root, line, repository) {
  const here = (name) => String(name ?? "").toLowerCase() === String(repository ?? "").toLowerCase();
  const own = line.family(root.issueNumber);
  const blockers = [...own]
    .flatMap((member) => line.openBlockers(member))
    .filter((blocker) => here(blocker?.repository) && !own.has(blocker.number))
    .map(({ number }) => number);
  const park = parkedRecords(root?.issue?.comments ?? []).at(-1);
  const wait = WAITED.exec(awaitedOf(String(park?.blocked ?? ""))?.on ?? "");
  const waited = wait && (wait[1] === undefined || here(wait[1])) ? [Number(wait[2])] : [];
  return line.waitsOn([...blockers, ...waited]).filter((number) => !own.has(number));
}

// Why the refine queue may take a held Backlog root, or "" when it may not:
// every blocker that holds it is next to build (ahead.mjs nextToBuild), and
// once those blockers are set aside the root reads as one the refine queue
// takes. `freed` is the classification with those blockers set aside, the
// way onlyItsBranch sets a branch aside, so any other hold (a park, a
// supersedes record, a branch) still holds the root. A Todo root never
// reads `freed`: it is refined already, and its blockers decide its build.
function aheadOf(group, members, line, freed, summarize) {
  if (group.kind !== "hold" || group.projectStatus !== "Backlog") {
    return "";
  }
  const unblocked = freed().get(group.rootIssueNumber);
  const kind = unblocked === undefined ? null : summarize(unblocked).kind;
  if (kind !== "eligible" && kind !== "needs-refinement") {
    return "";
  }
  const own = new Set(members);
  const waits = [
    ...new Set(
      members
        .flatMap((member) => line.openBlockers(member))
        .filter((blocker) => !own.has(blocker.number))
        .map(({ number }) => `#${number}`),
    ),
  ];
  if (waits.length === 0) {
    return "";
  }
  return (
    `#${group.rootIssueNumber} waits only for ${waits.join(", ")}, which the build queue can take next, ` +
    "so it is refined now, one step ahead of the build"
  );
}

// The classifier's groups, cut to what route.mjs reads. `unfinishedTodo`
// marks a Todo root that nothing but its own unfinished branch holds,
// `inFlight` names the branch of a root in flight, or is "", `asking`
// says whether a root in flight waits for the owner's answer, and `awaits`
// lists the issues a root in flight waits for (route.mjs). `members` lists
// the group's issues, its root first. `ahead` says why the refine queue may
// take a held Backlog root (aheadOf), or is "".
// `repository` decides whether a spec is built test first or plain; a
// caller that leaves it out reads every spec as plain. The input's `epics`
// lists the open issues labelled Effort 13, which go to refinement
// (epic.mjs epicGroup); a snapshot taken before that list existed has none.
export function classify(input, { flow = "plan", repository = "" } = {}) {
  const taken = { items: [], issues: [], pullRequests: [], branches: [], ...input };
  const today = taken.today ?? localDate(new Date());
  const { groups, missingEvidence } = classifyQueue(taken, { today });
  const states = new Map(taken.issues.map(({ number, state }) => [number, String(state ?? "").toLowerCase()]));
  const summarize = summarizer({ flow, repository, epics: taken.epics ?? [], states });
  const line = lineup(taken);
  let unblocked = null;
  const freed = () => {
    if (unblocked === null) {
      const issues = taken.issues.map((found) =>
        Array.isArray(found.blockedBy)
          ? { ...found, blockedBy: found.blockedBy.filter((blocker) => !line.nextToBuild(blocker)) }
          : found,
      );
      unblocked = new Map(
        classifyQueue({ ...taken, issues }, { today }).groups.map((found) => [found.rootIssueNumber, found]),
      );
    }
    return unblocked;
  };
  return {
    groups: groups.map((found) => {
      const group = summarize(found);
      const todo = group.unfinishedBranch && group.projectStatus === "Todo";
      const root = (found.records ?? []).find(({ issueNumber }) => issueNumber === found.rootIssueNumber);
      const closed = String(root?.issue?.state ?? "").toLowerCase() === "closed";
      const inFlight = inFlightBranch(group, taken.branches, closed);
      const members = [
        found.rootIssueNumber,
        ...(found.records ?? []).map(({ issueNumber }) => issueNumber).filter((number) => number !== found.rootIssueNumber),
      ];
      return {
        ...group,
        unfinishedTodo: todo && onlyItsBranch(taken, today, group.rootIssueNumber, summarize),
        inFlight,
        asking: inFlight !== "" && asksOwner(root),
        awaits: inFlight ? awaitedBy(root ?? { issueNumber: found.rootIssueNumber }, line, taken.repository) : [],
        members,
        ahead: aheadOf(group, members, line, freed, summarize),
      };
    }),
    missingEvidence,
    branches: taken.branches,
  };
}

// Merge readiness decides between the build and the merge queue, so only
// In Progress roots need it; `only` limits the reads to one root.
export function readinessOf(classified, readPulls, only = null) {
  const verdicts = new Map();
  for (const group of classified.groups) {
    const wanted = only === null || group.rootIssueNumber === only;
    if (wanted && group.kind === "in-progress") {
      verdicts.set(group.rootIssueNumber, readiness(group.rootIssueNumber, classified.branches, readPulls));
    }
  }
  return verdicts;
}

// A pick passes its `deadline` (deadline.mjs), and the read throws OutOfTime
// once it passes; no read of a pull request starts after it either. `reads`
// replaces any of GITHUB's in a test.
export function readQueue({ queue, repository, dir, only = null, apply = true, flow = "plan", deadline = null }, reads = {}) {
  const github = { ...GITHUB, ...reads };
  return withinBudget(
    () => {
      const classified = classify(takeSnapshot({ queue, repository, dir, apply, deadline }, github), { flow, repository });
      const pulls = github.pulls(repository);
      const timed = (branch) => {
        inTime(deadline);
        return pulls(branch);
      };
      return { classified, verdicts: readinessOf(classified, timed, only) };
    },
    { limits: github.limits },
  );
}

export const LIVE = new Set(["running", "pending", "paused"]);

// Another live run of the same queue holds a root this run would pick too.
// A trigger binding's capacity keeps its own runs apart; this keeps a run
// started by hand from working beside them. `runs` is `archon workflow
// status --json`'s list, which includes this run.
export function busyWith(runs, workflow, self) {
  return runs.filter((run) => run.workflow_name === workflow && run.id !== self && LIVE.has(run.status));
}

export function liveRuns(cwd) {
  const result = spawnSync("archon", ["workflow", "status", "--json"], { cwd, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`archon workflow status failed: ${result.stderr.trim()}`);
  }
  return JSON.parse(result.stdout).runs;
}

// Archon's run worktrees outlive their runs, so a branch one of them has
// checked out stays there until something switches away from it. `porcelain`
// is `git worktree list --porcelain`; `self` is this worktree, left out.
export function worktreeBranches(porcelain, self) {
  const held = new Map();
  for (const block of porcelain.split(/\n\s*\n/u)) {
    const path = block.match(/^worktree (.+)$/mu)?.[1];
    const branch = block.match(/^branch refs\/heads\/(.+)$/mu)?.[1];
    if (path && branch && resolve(path) !== resolve(self)) {
      held.set(branch, path);
    }
  }
  return held;
}

export function heldElsewhere(cwd) {
  const git = (args) => execFileSync("git", args, { cwd, encoding: "utf8" });
  return worktreeBranches(git(["worktree", "list", "--porcelain"]), git(["rev-parse", "--show-toplevel"]).trim());
}

export function historyOf(path) {
  return existsSync(path) ? readJson(path) : [];
}

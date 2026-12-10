import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { commitAll, git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { runGit } from "../../archon-worktree-cleanup/scripts/cleanup.mjs";
import {
  applyDecisions,
  failureGroups,
  failureOf,
  gather,
  issueOf,
  issuesOf,
  parksOn,
  projectRepositories,
  reportOf,
  runRepository,
  shapeProblems,
  staleOf,
  workflowStats,
} from "./review.mjs";

const PARK = (blocked, unblocks) => `## Parked\n\n<!-- dod-guard-parked -->\n\nBlocked: ${blocked}\nUnblocks when: ${unblocks}`;
const ok = (stdout) => ({ status: 0, stdout: typeof stdout === "string" ? stdout : JSON.stringify(stdout), stderr: "" });

let serial = 0;
// Archon's run listing names a run's project by id only; it has no
// codebase_name or repository field.
function run({ workflow = "pbi-build-queue", status = "completed", binding = "b-build", project = "p-or", at = "2026-11-24T10:00:00Z", minutes = 10, nodes = [], inputs = {} } = {}) {
  serial += 1;
  const id = `00000000-0000-4000-8000-${String(serial).padStart(12, "0")}`;
  const done = status === "completed" || status === "failed" ? new Date(Date.parse(at) + minutes * 60_000).toISOString() : null;
  return {
    id,
    workflow_name: workflow,
    status,
    codebase_id: project,
    started_at: at,
    completed_at: done,
    working_path: null,
    metadata: { resource_start: binding ? { bindingId: binding } : undefined, inputs },
    nodes,
  };
}

const node = (nodeId, extra = {}) => ({ nodeId, state: "completed", durationMs: 1000, outputPreview: "", ...extra });

const spent = (usd) => ({ spend: { costUsd: { source: "provider", value: usd } }, node: { kind: "agent" } });

test("workflowStats counts the ticks a low GitHub budget cost, whether the pick or a later step gave up", () => {
  const low = "GitHub's API budget is low (the REST budget has 12 of 5000 left until 15:00 UTC)";
  const atPick = run({ nodes: [node("pick", { outputPreview: `{"state":"busy","issue":null,"reason":"${low}"}` })] });
  const midRun = run({
    nodes: [
      node("pick", { outputPreview: '{"state":"picked","issue":7}' }),
      node("close", { outputPreview: `{\n  "discoveries": 0,\n  "parked": false,\n  "issue": 7,\n  "reason": "${low}"` }),
    ],
  });
  const otherBusy = run({ nodes: [node("pick", { outputPreview: '{"state":"busy","issue":null,"reason":"pbi-build-queue is already running (r1)"}' })] });

  const [row] = workflowStats([atPick, midRun, otherBusy]);

  assert.equal(row.budgetSkips, 2);
  assert.equal(row.idle, 2);
});

test("workflowStats counts the ticks low memory cost apart from the ones a low budget cost", () => {
  const short = "This machine is low on memory (612 MB available, below the 1024 MB a queue keeps free), so this tick waits for the next";
  const atPick = run({ nodes: [node("pick", { outputPreview: `{"state":"busy","issue":null,"reason":"${short}"}` })] });
  const reported = run({ nodes: [node("report", { outputPreview: `{"state":"busy","issue":null,"reason":"busy: ${short}","roots":[]}` })] });
  const otherBusy = run({ nodes: [node("pick", { outputPreview: '{"state":"busy","issue":null,"reason":"pbi-build-queue is already running (r1)"}' })] });

  const [row] = workflowStats([atPick, reported, otherBusy]);

  assert.equal(row.memorySkips, 2);
  assert.equal(row.budgetSkips, 0);
});

test("workflowStats counts idle fires apart from fires that worked and names the costliest and slowest leaf nodes", () => {
  const idle = () => run({ workflow: "pbi-merge-queue", binding: "b-merge", nodes: [node("pick", { outputPreview: '{"state":"idle","issue":null}' })] });
  const worked = run({
    workflow: "pbi-merge-queue",
    binding: "b-merge",
    nodes: [
      node("pick", { outputPreview: '{"state":"picked","issue":7}' }),
      // A loop reports every pass's cost; its children show only the last.
      node("steps", { durationMs: 90_000, execution: spent(2) }),
      node("steps.merge", { durationMs: 90_000 }),
      node("steps.review", { durationMs: 2000, execution: spent(1.234) }),
      node("steps.answer", { durationMs: 9_000_000, execution: { node: { kind: "wait" } } }),
    ],
  });
  const [row] = workflowStats([idle(), idle(), worked]);
  assert.equal(row.runs, 3);
  assert.equal(row.idle, 2);
  assert.equal(row.worked, 1);
  assert.equal(row.medianMinutes, 10);
  assert.equal(row.costUsd, 2);
  assert.deepEqual(
    row.heaviest.map(({ node: id, costUsd, totalMinutes }) => [id, costUsd, totalMinutes]),
    [
      ["steps.review", 1.23, 0],
      ["steps", 0.77, null],
      ["steps.merge", 0, 1.5],
      ["pick", 0, 0.1],
    ],
  );
});

test("failureOf names the deepest failed node and issueOf reads the input or a pick", () => {
  const failed = run({
    status: "failed",
    nodes: [node("steps", { state: "failed", error: "child failed" }), node("steps.root__act", { state: "failed", error: "settle did not run" })],
  });
  assert.deepEqual(failureOf(failed), { node: "steps.root__act", error: "settle did not run" });
  assert.equal(issueOf(run({ inputs: { issue: "480" } })), 480);
  assert.equal(issueOf(run({ nodes: [node("pick", { outputPreview: '{"state":"picked","issue":484}' })] })), 484);
  assert.equal(issueOf(run({ nodes: [node("pick", { outputPreview: '{"state":"idle","issue":null}' })] })), null);
});

test("staleOf says why nobody would resume a failed run, and null when someone might", () => {
  const picked = (issue) => [node("pick", { outputPreview: `{"state":"picked","issue":${issue}}` })];
  const failed = run({ status: "failed", nodes: picked(5), at: "2026-11-24T01:00:00Z" });
  const later = run({ status: "completed", nodes: picked(5), at: "2026-11-24T05:00:00Z" });
  const known = { runs: [failed, later], bindings: ["b-build"], installed: ["pbi-build-queue"], issueState: null };
  assert.equal(staleOf(failed, known).kind, "superseded");
  assert.equal(staleOf(failed, { ...known, runs: [failed] }), null);
  const held = run({ status: "completed", at: "2026-11-24T06:00:00Z", nodes: [...picked(5), node("close", { outputPreview: '{"reason":"#5 is held: issue #5 is parked"}' })] });
  assert.equal(staleOf(failed, { ...known, runs: [failed, held] }), null);
  assert.equal(staleOf(failed, { ...known, runs: [failed], issueState: { number: 5, state: "closed" } }).kind, "issue-closed");
  const noIssue = run({ status: "failed", binding: "b-gone" });
  assert.equal(staleOf(noIssue, { ...known, runs: [noIssue] }).kind, "binding-removed");
  const retired = run({ status: "failed", workflow: "old-flow", binding: "b-build" });
  assert.equal(staleOf(retired, { ...known, runs: [retired] }).kind, "workflow-removed");
  // Another project's run on the same issue number is other work.
  const elsewhere = run({ status: "completed", nodes: picked(5), project: "p-other", at: "2026-11-24T05:00:00Z" });
  assert.equal(staleOf(failed, { ...known, runs: [failed, elsewhere] }), null);
});

test("runRepository reads a run's repository from its project, else its binding", (t) => {
  const folder = initRepo(t, "review-folder-");
  git(folder, ["remote", "add", "origin", "https://github.com/o/home.git"]);
  const projects = [
    { id: "p-or", kind: "repo", key: "o/r", default_cwd: "/nowhere" },
    { id: "p-home", kind: "folder", key: "_folder/home", default_cwd: folder },
    { id: "p-gone", kind: "folder", key: "_folder/gone", default_cwd: "/nowhere" },
  ];
  const gh = fakeRun([["archon project list --json", ok({ projects })]]);
  const map = projectRepositories(gh.fn, runGit);
  assert.deepEqual([...map], [["p-or", "o/r"], ["p-home", "o/home"]]);
  const repositoryOf = runRepository(map, [{ id: "b-build", repository: "o/bound" }]);
  assert.equal(repositoryOf(run({ project: "p-home" })), "o/home");
  assert.equal(repositoryOf(run({ project: null })), "o/bound");
  assert.equal(repositoryOf(run({ project: "p-gone", binding: null })), null);
});

// A refine run that takes several roots shows its last close at the top, in
// its loop of roots, and its verdict in report. close prints no pick state,
// and report lists issue numbers only, so neither misleads the scan.
test("a refine run that took several roots reads as the last root it took", () => {
  const refine = (verdict, lastClose) =>
    run({
      workflow: "pbi-refine-queue",
      binding: "b-refine",
      at: "2026-11-24T05:00:00Z",
      nodes: [node("preflight", { outputPreview: '{"repository":"o/r"}' }), node("roots", { outputPreview: lastClose }), node("report", { outputPreview: verdict })],
    });
  const failed = run({ workflow: "pbi-refine-queue", binding: "b-refine", status: "failed", at: "2026-11-24T01:00:00Z", nodes: [node("pick", { outputPreview: '{"state":"picked","issue":6}' })] });
  const known = { runs: [failed], bindings: ["b-refine"], installed: ["pbi-refine-queue"], issueState: null };
  // #5 ended held, then the next pick found nothing: not an idle fire, and no work.
  const heldThenIdle = refine(
    '{"state":"picked","issue":5,"reason":"#5 is held: issue #5 is parked: q","roots":[5]}',
    '{"discoveries":0,"parked":false,"issue":null,"reason":"idle: no root waits for the refine queue"}',
  );
  assert.deepEqual([issueOf(heldThenIdle), workflowStats([heldThenIdle])[0].idle], [5, 0]);
  assert.equal(staleOf(failed, { ...known, runs: [failed, heldThenIdle] }), null);
  // #5 ended held and #6 moved on: the run worked #6 and supersedes its failed run.
  const movedOn = refine(
    '{"state":"picked","issue":6,"reason":"#6 moved to the build queue","roots":[5,6]}',
    '{"discoveries":0,"parked":false,"issue":6,"reason":"#6 moved to the build queue"}',
  );
  assert.equal(issueOf(movedOn), 6);
  assert.equal(staleOf(failed, { ...known, runs: [failed, movedOn] }).kind, "superseded");
  // A run that ended before report still names its last root.
  const cut = refine("", '{"discoveries":0,"parked":false,"issue":6,"reason":"#6 moved to the build queue"}');
  assert.equal(issueOf(cut), 6);
});

// The build and merge queues take roots in a loop as the refine queue does.
// A run's report names its last root and lists every root it took, and only
// the last root's reason reaches the top level.
test("a queue run is on the line of every root it worked, but not of the held root it stopped on", () => {
  const failedOn = (issue) =>
    run({ status: "failed", at: "2026-11-24T01:00:00Z", nodes: [node("pick", { outputPreview: `{"state":"picked","issue":${issue}}` })] });
  const [four, five] = [failedOn(4), failedOn(5)];
  const tookTwo = run({
    at: "2026-11-24T05:00:00Z",
    nodes: [
      node("preflight", { outputPreview: '{"repository":"o/r"}' }),
      node("roots", { outputPreview: '{"discoveries":0,"parked":false,"issue":5,"reason":"#5 is held: issue #5 is parked: q","again":true}' }),
      node("report", { outputPreview: '{"state":"picked","issue":5,"reason":"#5 is held: issue #5 is parked: q","roots":[4,5]}' }),
    ],
  });
  const known = { runs: [four, five, tookTwo], bindings: ["b-build"], installed: ["pbi-build-queue"], issueState: null };
  assert.deepEqual(issuesOf(tookTwo), [5, 4]);
  const indented = run({ nodes: [node("report", { outputPreview: '{\n  "state": "picked",\n  "issue": 5,\n  "roots": [\n    4,\n    5\n  ]\n}' })] });
  assert.deepEqual(issuesOf(indented).sort(), [4, 5]);
  assert.equal(staleOf(four, known).kind, "superseded");
  assert.equal(staleOf(five, known), null);
  assert.equal(workflowStats([tookTwo])[0].idle, 0);
});

test("a queue's report of a pick the API budget refused counts as a budget skip", () => {
  const low = "GitHub's API budget is low (the REST budget has 12 of 5000 left until 15:00 UTC)";
  const skipped = run({
    nodes: [
      node("roots", { outputPreview: `{"discoveries":0,"parked":false,"issue":null,"reason":"busy: ${low}","again":false}` }),
      node("report", { outputPreview: `{"state":"busy","issue":null,"reason":"busy: ${low}","roots":[]}` }),
    ],
  });
  assert.deepEqual([workflowStats([skipped])[0].budgetSkips, workflowStats([skipped])[0].idle], [1, 1]);
});

test("failureGroups puts runs that failed the same way on one line", () => {
  const entry = (id, error) => ({ id, workflow: "pbi-build-queue", node: "steps.root__act", error });
  const groups = failureGroups([
    entry("a", "settle did not run at 3f2a9c1d"),
    entry("b", "settle did not run at 77aa00bc"),
    entry("a", "settle did not run at 3f2a9c1d"),
    entry("c", "something else"),
  ]);
  assert.deepEqual(
    groups.map(({ runs }) => runs),
    [["a", "b"], ["c"]],
  );
});

test("parksOn reads trusted parks and every later comment by someone with write access", () => {
  const comments = [
    { id: 1, author_association: "OWNER", created_at: "2026-11-20T00:00:00Z", body: PARK("needs an answer", "the owner answers Q1") },
    { id: 2, author_association: "NONE", created_at: "2026-11-21T00:00:00Z", body: PARK("stranger", "never") },
    { id: 3, author_association: "OWNER", created_at: "2026-11-21T00:00:00Z", body: "Q1: A" },
    { id: 4, author_association: "OWNER", created_at: "2026-11-22T00:00:00Z", body: "## Refinement\n\n<!-- dod-guard-refinement -->" },
    { id: 5, author_association: "NONE", created_at: "2026-11-22T00:00:00Z", body: "drive-by" },
  ];
  const [park, ...rest] = parksOn(comments, { repository: "o/r", issue: 9, title: "t" });
  assert.equal(rest.length, 0);
  assert.equal(park.comment, 1);
  assert.equal(park.blocked, "needs an answer");
  assert.deepEqual(
    park.after.map(({ id, record }) => [id, record]),
    [
      [3, false],
      [4, true],
    ],
  );
});

// --- apply ---

const OPEN_ID = "11111111-1111-4111-8111-111111111111";
const digestOf = (extra = {}) => ({
  limit: 10,
  writable: ["o/r", "o/pack"],
  parks: [{ repository: "o/r", issue: 9, comment: 1 }],
  failures: [],
  open: [],
  ...extra,
});
const decisionsOf = (actions, extra = {}) => ({ actions, findings: [], owner: [], summary: "s", ...extra });
const unpark = (when) => ({ kind: "unpark", repository: "o/r", issue: 9, comment: 1, when, reason: "r" });

// A fake gh and archon that answer only what a test names; any other call fails the test.
function fakeRun(routes) {
  const calls = [];
  const fn = (command, args) => {
    const joined = `${command} ${args.join(" ")}`;
    calls.push(joined);
    for (const [prefix, reply] of routes) {
      if (joined.startsWith(prefix)) return typeof reply === "function" ? reply(joined) : reply;
    }
    throw new Error(`unexpected call: ${joined}`);
  };
  return { fn, calls };
}
const commentsRoute = (comments) => ["gh api --paginate --slurp repos/o/r/issues/9/comments", ok([comments])];
const parkComment = { id: 1, author_association: "OWNER", created_at: "2026-11-20T00:00:00Z", body: PARK("waits on #4", "#4 merges") };

// Failed runs of some workflows (probe-select, codex-migrate) have ids of 32
// hex characters with no dashes.
const UNDASHED = "6d268c3d1b6ac032af0b588d4f739f1e";
const UNDASHED_TOO = "b43d1f8bdce29f4669fc4fb7c3c198b2";
// A failed run nobody needs: its workflow is gone and it has no worktree.
const retired = (id) => ({ id, workflow: "probe-select", binding: null, project: "o/r", issue: null, stale: { kind: "workflow-removed", reason: "its workflow probe-select is no longer installed" } });
const cancellable = (ids) =>
  fakeRun([
    ["archon workflow list --json", ok({ workflows: [{ name: "pbi-build-queue" }] })],
    ...ids.flatMap((id) => [
      [`archon workflow get ${id} --json`, ok({ status: "failed", working_path: null, metadata: {} })],
      [`archon workflow abandon ${id} --json`, ok({ ok: true, status: "cancelled" })],
    ]),
  ]);
const cancel = (id) => ({ kind: "abandon", run: id, reason: "r" });

test("E1: a cancel of a listed failed run with a 32-character id is applied", () => {
  const archon = cancellable([UNDASHED]);
  const result = applyDecisions({ run: archon.fn, git: runGit, digest: digestOf({ open: [retired(UNDASHED)] }), decisions: decisionsOf([cancel(UNDASHED)]) });
  assert.deepEqual(
    result.applied.map(({ kind, run: id }) => [kind, id]),
    [["abandon", UNDASHED]],
  );
  assert.deepEqual(result.refused, []);
  assert.ok(archon.calls.includes(`archon workflow abandon ${UNDASHED} --json`));
});

test("E2: a transient release on a listed failed run with a 32-character id on the same issue passes the check", () => {
  const parked = [];
  const park = (options) => {
    parked.push(options);
    return { ok: true, problem: null };
  };
  const failed = { id: UNDASHED_TOO, workflow: "codex-migrate", issue: 9, startedAt: "2026-11-19T00:00:00.000Z", node: "migrate", error: "request failed: read ECONNRESET" };
  const gh = fakeRun([commentsRoute([parkComment])]);
  const result = applyDecisions({ run: gh.fn, git: runGit, park, digest: digestOf({ open: [failed] }), decisions: decisionsOf([unpark({ type: "transient", run: UNDASHED_TOO })]) });
  assert.deepEqual(result.refused, []);
  assert.equal(result.applied.length, 1);
  assert.deepEqual(parked, [{ action: "unpark", repository: "o/r", issue: 9 }]);
});

test("E3: a wrong decision is refused with its reason, and the other decisions in the file are made", () => {
  const unknown = "0123456789abcdef0123456789abcdef";
  const archon = cancellable([UNDASHED, UNDASHED_TOO]);
  const result = applyDecisions({
    run: archon.fn,
    git: runGit,
    digest: digestOf({ open: [retired(UNDASHED), retired(UNDASHED_TOO)] }),
    decisions: decisionsOf([cancel(UNDASHED), cancel(unknown), cancel(UNDASHED_TOO)]),
  });
  assert.deepEqual(
    result.applied.map(({ run: id }) => id),
    [UNDASHED, UNDASHED_TOO],
  );
  assert.deepEqual(result.refused, [{ kind: "abandon", run: unknown, reason: `run ${unknown} is not a failed run in the digest` }]);
  assert.ok(!archon.calls.some((call) => call.includes(unknown)));
});

test("a decision that fails a check is refused with its reason, whatever the check, and a sound one is still made", () => {
  const unlisted = "22222222-2222-4222-8222-222222222222";
  const filing = (extra) => ({ kind: "file", repository: "o/pack", key: "k-1", title: "t", idea: "i", context: "c", reason: "r", ...extra });
  const file = () => 41;
  const gh = fakeRun([["gh issue list --repo o/pack", ok([])]]);
  const result = applyDecisions({
    run: gh.fn,
    git: runGit,
    file,
    digest: digestOf({ open: [retired(OPEN_ID)] }),
    decisions: decisionsOf([
      { kind: "answer", reason: "r" },
      { ...unpark({ type: "merged", repository: "o/r", number: 4 }), issue: 10 },
      unpark({ type: "later" }),
      unpark({ type: "answered" }),
      unpark({ type: "transient", run: unlisted }),
      cancel(unlisted),
      { ...cancel(OPEN_ID), reason: " " },
      filing({ key: "k-elsewhere", repository: "x/y" }),
      filing({ key: "K!" }),
      filing({ key: "k-untitled", title: "" }),
      filing({ key: "k-no-idea", idea: "" }),
      filing({ key: "k-asks", questions: "q" }),
      filing(),
      filing({ title: "again" }),
    ]),
  });
  assert.deepEqual(
    result.refused.map(({ reason }) => reason),
    [
      "kind must be one of unpark, abandon, file",
      "no park in the digest matches o/r#10 comment 1",
      "when.type must be one of merged, closed, answered, transient",
      "when answered needs comment",
      "when transient needs run, a failed run in the digest on the same issue",
      `run ${unlisted} is not a failed run in the digest`,
      "reason is empty",
      "x/y is not a repository this run may file on",
      "key must be 3 to 81 lowercase letters, digits and hyphens",
      "title must be 1 to 200 characters",
      "idea and context must be filled",
      "questions must be a list of strings",
      "key k-1 is used by an earlier file action",
    ],
  );
  assert.deepEqual(
    result.applied.map(({ key, issue }) => [key, issue]),
    [["k-1", 41]],
  );
  assert.deepEqual(result.failed, []);
});

test("a decision live state no longer supports is refused while the rest are made", () => {
  const park = () => ({ ok: true, problem: null });
  const archon = cancellable([UNDASHED]);
  const gh = fakeRun([commentsRoute([parkComment]), ["gh api repos/o/r/pulls/4", ok({ merged: false })]]);
  const both = (command, args) => (command === "gh" ? gh.fn(command, args) : archon.fn(command, args));
  const result = applyDecisions({
    run: both,
    git: runGit,
    park,
    digest: digestOf({ open: [retired(UNDASHED)] }),
    decisions: decisionsOf([unpark({ type: "merged", repository: "o/r", number: 4 }), cancel(UNDASHED)]),
  });
  assert.deepEqual(
    result.refused.map(({ kind, reason }) => [kind, reason]),
    [["unpark", "o/r#4 is not merged"]],
  );
  assert.deepEqual(
    result.applied.map(({ kind, run: id }) => [kind, id]),
    [["abandon", UNDASHED]],
  );
});

test("a problem with the file as a whole writes nothing, whatever its decisions", () => {
  const archon = cancellable([UNDASHED]);
  const sound = [cancel(UNDASHED)];
  const misread = [
    [null, "decisions.json is not an object"],
    [{ ...decisionsOf(sound), actions: {} }, "actions must be a list"],
    [decisionsOf(sound, { summary: "" }), "summary is empty"],
    [decisionsOf(sound, { findings: [{ area: "trigger", subject: "b", finding: "", recommendation: "r" }] }), "findings[0]: finding must be filled"],
    [decisionsOf(sound, { findings: [{ area: "mood", subject: "b", finding: "f", recommendation: "r" }] }), "findings[0]: area must be one of trigger, workflow, failure, park, other"],
    [decisionsOf(sound, { owner: "none" }), "owner must be a list"],
  ];
  for (const [decisions, problem] of misread) {
    assert.deepEqual(shapeProblems(digestOf({ open: [retired(UNDASHED)] }), decisions), [problem]);
    assert.throws(() => applyDecisions({ run: archon.fn, git: runGit, digest: digestOf({ open: [retired(UNDASHED)] }), decisions }), { message: `nothing was written: ${problem}` });
  }
  assert.deepEqual(archon.calls, []);

  const ask = (issue) => ({ repository: "o/r", issue, question: "q", recommended: "a", why: "w" });
  const asked = shapeProblems(digestOf(), decisionsOf([], { owner: [ask(9), ask(10), { ...ask(9), issue: "9" }] }));
  assert.deepEqual(asked, [
    "owner[1]: repository and issue must name one of the digest's parks",
    "owner[2]: repository and issue must name one of the digest's parks",
  ]);
});

test("an unpark lands only when its condition holds live, and a refused one writes nothing", () => {
  const parked = [];
  const park = (options) => {
    parked.push(options);
    return { ok: true, problem: null };
  };
  const merged = fakeRun([commentsRoute([parkComment]), ["gh api repos/o/r/pulls/4", ok({ merged: true })]]);
  const done = applyDecisions({ run: merged.fn, git: runGit, park, digest: digestOf(), decisions: decisionsOf([unpark({ type: "merged", repository: "o/r", number: 4 })]) });
  assert.equal(done.applied.length, 1);
  assert.deepEqual(parked, [{ action: "unpark", repository: "o/r", issue: 9 }]);

  const open = fakeRun([commentsRoute([parkComment]), ["gh api repos/o/r/pulls/4", ok({ merged: false })]]);
  const refused = applyDecisions({ run: open.fn, git: runGit, park, digest: digestOf(), decisions: decisionsOf([unpark({ type: "merged", repository: "o/r", number: 4 })]) });
  assert.match(refused.refused[0].reason, /not merged/u);
  assert.equal(parked.length, 1);

  const second = { ...parkComment, id: 2 };
  const twice = fakeRun([commentsRoute([parkComment, second])]);
  const both = applyDecisions({ run: twice.fn, git: runGit, park, digest: digestOf(), decisions: decisionsOf([unpark({ type: "closed", repository: "o/r", number: 4 })]) });
  assert.match(both.refused[0].reason, /2 parks/u);
  assert.equal(parked.length, 1);
});

test("an answered unpark needs a later reply from the owner that is not a workflow record", () => {
  const park = () => ({ ok: true, problem: null });
  const reply = (body) => ({ id: 3, author_association: "OWNER", created_at: "2026-11-21T00:00:00Z", body });
  const decisions = decisionsOf([unpark({ type: "answered", comment: 3 })]);
  const record = fakeRun([commentsRoute([parkComment, reply("## Refinement\n\n<!-- dod-guard-refinement -->")])]);
  assert.match(applyDecisions({ run: record.fn, git: runGit, park, digest: digestOf(), decisions }).refused[0].reason, /workflow record/u);
  const human = fakeRun([commentsRoute([parkComment, reply("Q1: A, Q2: B")])]);
  assert.equal(applyDecisions({ run: human.fn, git: runGit, park, digest: digestOf(), decisions }).applied.length, 1);
});

test("a transient unpark needs a failed run on the same issue that the provider or network dropped", () => {
  const park = () => ({ ok: true, problem: null });
  const failure = (issue, error, startedAt = "2026-11-19T00:00:00.000Z") => ({ id: OPEN_ID, workflow: "pbi-refine-queue", issue, startedAt, node: "steps.root__refine", error });
  const decisions = decisionsOf([unpark({ type: "transient", run: OPEN_ID })]);
  const drop = "Provider plugin claude protocol failed (invalid_message): provider stream ended before settled";
  const gh = fakeRun([commentsRoute([parkComment])]);
  assert.equal(applyDecisions({ run: gh.fn, git: runGit, park, digest: digestOf({ failures: [failure(9, drop)] }), decisions }).applied.length, 1);
  const after = digestOf({ failures: [failure(9, drop, "2026-11-21T00:00:00.000Z")] });
  assert.match(applyDecisions({ run: gh.fn, git: runGit, park, digest: after, decisions }).refused[0].reason, /park came before/u);
  const real = digestOf({ failures: [failure(9, "fatal: pathspec 'a.cs.uid' did not match any files")] });
  assert.match(applyDecisions({ run: gh.fn, git: runGit, park, digest: real, decisions }).refused[0].reason, /provider or network/u);
  const elsewhere = digestOf({ failures: [failure(10, "provider stream ended")] });
  assert.match(applyDecisions({ run: gh.fn, git: runGit, park, digest: elsewhere, decisions }).refused[0].reason, /same issue/u);
});

function worktreeRepo(t) {
  const repo = initRepo(t, "review-");
  writeFileSync(join(repo, "a.txt"), "a\n");
  commitAll(repo);
  const remote = scratch(t, "review-remote-");
  git(remote, ["init", "-q", "--bare"]);
  git(repo, ["remote", "add", "origin", remote]);
  git(repo, ["push", "-q", "origin", "HEAD"]);
  const path = join(scratch(t, "review-wt-"), "wt");
  git(repo, ["worktree", "add", "-q", "-b", "task", path]);
  return { repo, path };
}

test("an abandon needs a stale run whose worktree loses nothing", (t) => {
  const { repo, path } = worktreeRepo(t);
  const triggersDir = scratch(t, "review-triggers-");
  const entry = (stale) => ({ id: OPEN_ID, workflow: "pbi-build-queue", binding: "b-gone", project: "o/r", issue: null, stale });
  const decisions = decisionsOf([{ kind: "abandon", run: OPEN_ID, reason: "r" }]);
  const archon = (workingPath, metadata = {}) =>
    fakeRun([
      [`archon workflow get ${OPEN_ID} --json`, ok({ status: "failed", working_path: workingPath, metadata })],
      [`archon workflow abandon ${OPEN_ID} --json`, ok({ ok: true, status: "cancelled", releasedWorktrees: [{ path: "/w/x", branch: "archon/x" }], cleanupWarnings: ["w1"] })],
    ]);

  // A main checkout: Archon keeps it unless the run claims to own it.
  const owned = { owned_worktree: { envId: "e", creationId: "c" } };
  const claimed = archon(repo, owned);
  const onCheckout = applyDecisions({ run: claimed.fn, git: runGit, triggersDir, digest: digestOf({ open: [entry({ kind: "superseded", reason: "s" })] }), decisions });
  assert.match(onCheckout.refused[0].reason, /points at a main checkout/u);
  assert.ok(!claimed.calls.some((call) => call.includes("abandon")));
  const unclaimed = archon(repo);
  assert.equal(applyDecisions({ run: unclaimed.fn, git: runGit, triggersDir, digest: digestOf({ open: [entry({ kind: "superseded", reason: "s" })] }), decisions }).applied.length, 1);

  const live = archon(path);
  const kept = applyDecisions({ run: live.fn, git: runGit, triggersDir, digest: digestOf({ open: [entry(null)] }), decisions });
  assert.match(kept.refused[0].reason, /may be the run to resume/u);

  const stale = { kind: "binding-removed", reason: "gone" };
  writeFileSync(join(path, "work.txt"), "unsaved\n");
  const dirty = archon(path);
  const held = applyDecisions({ run: dirty.fn, git: runGit, triggersDir, digest: digestOf({ open: [entry(stale)] }), decisions });
  assert.match(held.refused[0].reason, /worktree must stay: uncommitted changes/u);
  assert.ok(!dirty.calls.some((call) => call.includes("abandon")));

  commitAll(path, "unpushed work");
  const unpushed = archon(path);
  const local = applyDecisions({ run: unpushed.fn, git: runGit, triggersDir, digest: digestOf({ open: [entry(stale)] }), decisions });
  assert.match(local.refused[0].reason, /worktree must stay: its branch has 1 commit\(s\) on no remote/u);

  mkdirSync(triggersDir, { recursive: true });
  writeFileSync(join(triggersDir, "b-gone.json"), JSON.stringify({ binding: { bindingId: "b-gone" } }));
  const back = archon(path);
  assert.match(applyDecisions({ run: back.fn, git: runGit, triggersDir, digest: digestOf({ open: [entry(stale)] }), decisions }).refused[0].reason, /no longer holds/u);

  const gone = archon(join(path, "missing"));
  const freed = applyDecisions({ run: gone.fn, git: runGit, triggersDir: scratch(t), digest: digestOf({ open: [entry(stale)] }), decisions });
  assert.equal(freed.applied.length, 1);
  assert.ok(gone.calls.includes(`archon workflow abandon ${OPEN_ID} --json`));
  // What Archon removed is on record in the report.
  assert.deepEqual(freed.applied[0].removed, [{ path: "/w/x", branch: "archon/x" }]);
  assert.deepEqual(freed.applied[0].warnings, ["w1"]);
});

test("a file action files once per key, and the write limit holds", () => {
  const action = (key) => ({ kind: "file", repository: "o/pack", key, title: `Fix ${key}`, idea: "i", context: "c", questions: ["(Low) q"], reason: "r" });
  const bodies = [];
  const file = (_run, { body }) => {
    bodies.push(body);
    return 40 + bodies.length;
  };
  const listing = ok([{ number: 7, state: "OPEN", body: "x\n<!-- daily-review settle-skip -->" }]);
  const gh = fakeRun([["gh issue list --repo o/pack", listing]]);
  const result = applyDecisions({
    run: gh.fn,
    git: runGit,
    file,
    digest: digestOf({ limit: 1 }),
    decisions: decisionsOf([action("settle-skip"), action("idle-merge-fires"), action("third-one")]),
    runId: "run-1",
  });
  assert.deepEqual(
    result.applied.map(({ key, issue, existing }) => [key, issue, Boolean(existing)]),
    [
      ["settle-skip", 7, true],
      ["idle-merge-fires", 41, false],
    ],
  );
  assert.match(result.refused[0].reason, /limit of 1/u);
  assert.match(bodies[0], /<!-- daily-review idle-merge-fires -->/u);
  assert.match(bodies[0], /## Open questions/u);
  assert.equal(gh.calls.length, 1);
});

test("reportOf reports a run whose nodes failed from the files they left", (t) => {
  const dir = scratch(t);
  assert.equal(reportOf(dir).state, "failed");
  writeFileSync(join(dir, "collected.json"), JSON.stringify({ state: "ready", reason: "5 runs" }));
  writeFileSync(join(dir, "decisions.json"), JSON.stringify(decisionsOf([], { findings: [{ area: "trigger", subject: "b", finding: "f", recommendation: "r" }] })));
  writeFileSync(join(dir, "applied.json"), JSON.stringify({ applied: [], refused: [], failed: [], problem: "summary is empty" }));
  const report = reportOf(dir);
  assert.match(report.reason, /apply wrote nothing: summary is empty/u);
  assert.equal(report.findings.length, 1);
});

test("gather builds the digest from Archon's runs, the bindings and the parked issues", (t) => {
  const checkout = initRepo(t, "review-checkout-");
  git(checkout, ["remote", "add", "origin", "https://github.com/o/r.git"]);
  const pack = initRepo(t, "review-pack-");
  git(pack, ["remote", "add", "origin", "git@github.com:o/pack.git"]);
  const triggersDir = scratch(t, "review-triggers-");
  writeFileSync(
    join(triggersDir, "b-build.json"),
    JSON.stringify({ binding: { bindingId: "b-build", capacity: 1, overlap: "skip", launch: { cwd: checkout, workflowName: "pbi-build-queue", inputs: {} } }, schedule: { intervalSeconds: 1800 } }),
  );
  const now = Date.parse("2026-11-25T00:00:00Z");
  const recent = run({ at: "2026-11-24T12:00:00Z", status: "failed", nodes: [node("pick", { outputPreview: '{"state":"picked","issue":9}' }), node("steps.root__act", { state: "failed", error: "boom" })] });
  // A run whose project Archon does not list still has its binding's repository.
  const finished = run({ at: "2026-11-24T13:00:00Z", status: "failed", project: null, inputs: { issue: "12" } });
  const old = run({ at: "2026-11-20T12:00:00Z" });
  const self = run({ workflow: "daily-review", status: "running", at: "2026-11-24T23:59:00Z" });
  const parked = { ...parkComment, body: PARK("waits on PR #4", "PR #4 merges") };
  const gh = fakeRun([
    ["archon workflow runs --all --json --verbose --open", ok({ runs: [recent, finished] })],
    ["archon workflow runs --all --json --verbose", ok({ runs: [self, recent, finished, old] })],
    ["archon workflow list --json", ok({ workflows: [{ name: "pbi-build-queue" }] })],
    ["archon project list --json", ok({ projects: [{ id: "p-or", kind: "repo", key: "o/r", default_cwd: checkout }] })],
    ["gh api repos/o/r/issues/9", ok({ state: "open", title: "nine" })],
    ["gh api repos/o/r/issues/12", ok({ state: "closed", title: "twelve" })],
    ["gh api repos/o/r/issues/4", ok({ state: "closed", title: "four", pull_request: { merged_at: "2026-11-24T00:00:00Z" } })],
    ["gh search issues --repo o/r", ok([{ number: 9, title: "nine" }])],
    commentsRoute([parked]),
  ]);
  const digest = gather({ run: gh.fn, git: runGit, triggersDir, packDir: pack, now, hours: 24, self: self.id });
  assert.deepEqual(digest.writable, ["o/r", "o/pack"]);
  assert.equal(digest.window.complete, true);
  assert.deepEqual(
    digest.workflows.map(({ workflow, runs }) => [workflow, runs]),
    [["pbi-build-queue", 2]],
  );
  assert.equal(digest.failures[0].issue, 9);
  assert.equal(digest.failures[0].project, "o/r");
  assert.equal(digest.open[0].stale, null);
  assert.equal(digest.open[0].issueState.state, "open");
  assert.equal(digest.open[1].project, "o/r");
  assert.deepEqual(digest.open[1].stale, { kind: "issue-closed", reason: "its issue #12 is closed" });
  assert.equal(digest.open[0].worktree.kind, "none");
  assert.equal(digest.failureGroups[0].runs.length, 1);
  assert.equal(digest.bindings[0].repository, "o/r");
  assert.deepEqual(digest.parks[0].references, [{ number: 4, kind: "pull request", state: "closed", merged: true, title: "four" }]);
});

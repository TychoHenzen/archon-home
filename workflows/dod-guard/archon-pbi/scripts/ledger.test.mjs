import assert from "node:assert/strict";
import { test } from "node:test";
import { heldPark, stuckPark, waitPark } from "./parks.mjs";
import { bindingsOf, heldCapacity, ledger, progressOf, queueState, stallOf, triggerOf } from "./ledger.mjs";

const NOW = "2026-11-25T12:00:00.000Z";
const ago = (minutes) => new Date(Date.parse(NOW) - minutes * 60 * 1000).toISOString();

const group = (rootIssueNumber, kind, status = null, extra = {}) => ({
  rootIssueNumber,
  order: rootIssueNumber,
  kind,
  status,
  reasons: [],
  unfinishedBranch: false,
  openPullRequest: false,
  ...extra,
});
const binding = (queue) => ({ queue, name: `repo-pbi-${queue}-queue`, workflow: `pbi-${queue}-queue`, cwd: "C:/repo", intervalSeconds: 1800 });
const fired = (minutes, extra = {}) => ({ receivedAt: ago(minutes), status: "complete", blocker: null, ...extra });
const healthy = () => ["refine", "build", "merge"].map((queue) => ({ queue, binding: binding(queue), receipt: fired(5), blocker: null }));
const parked = (blocked) => ({
  author_association: "OWNER",
  body: `## Parked\n\n<!-- dod-guard-parked -->\n\nBlocked: ${blocked}\nUnblocks when: the owner answers`,
});
const moving = { step: "root__finish", since: ago(20), lastAt: ago(1), calls: 4, failed: 0, waiting: null, said: "" };
const queueRun = (id, queue, pick, extra = {}) => ({
  id,
  workflow_name: `pbi-${queue}-queue`,
  status: "running",
  working_path: `C:/wt/${id}`,
  inputs: {},
  pick: pick === null ? null : { issue: pick },
  progress: moving,
  tree: null,
  ...extra,
});

function read({ groups, live = [], queues = healthy(), issues = [], pulls = [], unlinked = [], readiness = new Map(), held = new Map(), items = [], openIssues = [] }) {
  return ledger({
    repository: "owner/repo",
    now: NOW,
    live,
    queues,
    annotated: { issues, pullRequests: pulls, unlinkedPullRequests: unlinked, items },
    classified: { groups },
    readiness,
    held,
    openIssues,
  });
}
const rowOf = (result, issue) => result.issues.find((row) => row.issue === issue);

test("queueState says whether each queue's trigger can start a run", () => {
  const state = (input, live = []) => queueState({ queue: "build", binding: binding("build"), receipt: fired(5), blocker: null, ...input }, live, NOW);
  assert.equal(state({ binding: null }).state, "missing");
  assert.equal(state({ receipt: null }).state, "silent");
  assert.match(state({ receipt: fired(4 * 60) }).detail, /last fired 4h ago/u);
  assert.equal(state({ receipt: fired(60) }).state, "idle");
  const blocked = state({ receipt: fired(5, { status: "skipped", blocker: { kind: "run", id: "0b03b065-aaaa" } }), blocker: { status: "pending" } });
  assert.equal(blocked.state, "blocked");
  assert.match(blocked.detail, /run 0b03b065 \(pending\) still holds the queue/u);
  // The write-off build run cac48537 ended at 11:05 on 2026-12-02 after the
  // 10:58 fire skipped for it, and the 11:28 fire started the next run.
  const skippedFor = fired(5, { status: "skipped", blocker: { kind: "run", id: "cac48537-aaaa" } });
  for (const status of ["completed", "failed", "cancelled"]) {
    const released = state({ receipt: skippedFor, blocker: { status } });
    assert.equal(released.state, "idle", status);
    assert.match(released.detail, new RegExp(`run cac48537 held its last fire and has ${status}`, "u"));
  }
  assert.equal(state({ receipt: skippedFor, blocker: { status: "running" } }).state, "blocked");
  assert.equal(state({ receipt: skippedFor, blocker: null }).state, "blocked");
  const working = state({}, [{ ...queueRun("cb2356da-1", "build", 7), stall: null }]);
  assert.equal(working.state, "working");
  assert.match(working.detail, /in step root__finish for 20 min/u);
  const stalled = state({}, [{ ...queueRun("cb2356da-1", "build", 7), stall: "its step root__finish has logged nothing for 2h 0m" }]);
  assert.equal(stalled.state, "stalled");
  assert.match(stalled.detail, /is stalled: its step root__finish has logged nothing/u);
});

// Archon refused the CardCleaner build binding with resource_capacity_conflict
// at every fire from 2026-11-25 13:28 UTC: the binding declared 3, Archon held 1.
test("queueState calls a queue whose last fire Archon refused blocked, and says why", () => {
  const resource = "pbi:github.com/owner/repo:build";
  const refused = (extra) => fired(5, { status: "rejected", error: "resource_capacity_conflict", resource, capacity: 3, held: 1, ...extra });
  const state = (receipt) => queueState({ queue: "build", binding: binding("build"), receipt, blocker: null }, [], NOW);
  const conflict = state(refused());
  assert.equal(conflict.state, "blocked");
  assert.match(conflict.detail, /Archon refused its last fire at .*: it holds pbi:github\.com\/owner\/repo:build at capacity 1, and the binding declares 3\. Set the binding's capacity to 1/u);
  assert.match(state(refused({ held: null })).detail, /at a capacity other than the 3 the binding declares/u);
  assert.match(state(refused({ error: "forge_refused" })).detail, /Archon refused its last fire at .*: forge_refused$/u);
  // The root rows of that queue say it cannot run.
  const queues = healthy().map((row) => (row.queue === "build" ? { ...row, receipt: refused() } : row));
  const result = read({ groups: [group(7, "pbi", "Todo")], queues, issues: [{ number: 7, state: "open", comments: [] }] });
  assert.equal(result.queues.find((row) => row.queue === "build").state, "blocked");
});

test("heldCapacity reads the capacity from the binding's newest fire Archon accepted", () => {
  const resource = "pbi:github.com/owner/repo:build";
  const build = { ...binding("build"), resource };
  const summary = (id, refused = false) => ({ id, sourceInstanceId: build.name, refusedBindings: refused ? [{ bindingId: build.name, status: "rejected" }] : [] });
  const entry = (requestStatus, capacity, extra = {}) => ({ bindings: [{ bindingId: build.name, status: "complete", requestStatus, intent: { resource, capacity }, ...extra }] });
  const inspected = { r2: entry(null, 3, { status: "pending" }), r3: entry("skipped", 1), r4: entry("admitted", 1) };
  const asked = [];
  const inspect = (id) => {
    asked.push(id);
    return inspected[id];
  };
  const receipts = [summary("r1", true), { ...summary("other"), sourceInstanceId: "elsewhere" }, summary("r2"), summary("r3"), summary("r4")];
  assert.equal(heldCapacity(build, receipts, inspect), 1);
  // Refused fires are never inspected, and the search stops at the first proof.
  assert.deepEqual(asked, ["r2", "r3"]);
  // A fire on the resource the binding named before proves nothing about this one.
  const moved = { r9: { bindings: [{ bindingId: build.name, status: "complete", requestStatus: "admitted", intent: { resource: "old", capacity: 2 } }] } };
  assert.equal(heldCapacity(build, [summary("r9")], (id) => moved[id]), null);
});

test("progressOf reads the open step, its open tool call, and what the agent last said", () => {
  const rows = [
    { type: "node_start", step: "root__start", ts: ago(90) },
    { type: "node_complete", step: "root__start", ts: ago(70) },
    { type: "node_start", step: "root__finish", ts: ago(60) },
    { type: "provider_event", step: "steps.root__finish", observedAt: ago(59), ts: ago(59), event: { type: "tool_call", toolCallId: "a", name: "Bash", title: "dotnet test" } },
    { type: "provider_event", step: "steps.root__finish", observedAt: ago(58), ts: ago(58), event: { type: "tool_call_update", toolCallId: "a", status: "failed" } },
    { type: "provider_event", step: "steps.root__finish", observedAt: ago(57), ts: ago(57), event: { type: "agent_message_chunk", text: "Rerunning   the\nbuild." } },
    { type: "provider_event", step: "steps.root__finish", observedAt: ago(56), ts: ago(56), event: { type: "tool_call", toolCallId: "b", name: "Bash", title: "dotnet build" } },
    { type: "node_skipped", step: "root__review", ts: ago(55) },
    { type: "watchdog_reset", step: "root__finish", ts: ago(54) },
  ];
  assert.deepEqual(progressOf(rows), {
    step: "root__finish",
    since: ago(60),
    rootSince: null,
    lastAt: ago(54),
    calls: 2,
    failed: 1,
    waiting: { name: "Bash", title: "dotnet build", since: ago(56) },
    said: "Rerunning the build.",
  });
  assert.equal(progressOf([...rows, { type: "node_complete", step: "root__finish", ts: ago(50) }]).step, null);
  assert.equal(progressOf([]).lastAt, null);
});

test("stallOf names a hung step, a step going round, and nothing while a run moves", () => {
  const tree = { lastCommitAt: ago(150), uncommitted: 3 };
  const waiting = { name: "Bash", title: "dotnet build" };
  const hung = stallOf({ ...moving, lastAt: ago(45), waiting }, tree, { now: NOW });
  assert.equal(
    hung,
    "its step root__finish has logged nothing for 45 min, waiting on a Bash call that never returned: dotnet build. In its worktree its last commit was 2h 30m ago, and 3 paths are uncommitted",
  );
  assert.match(
    stallOf({ ...moving, lastAt: ago(31), said: "Checking CI." }, null, { now: NOW }),
    /logged nothing for 31 min; it last said: Checking CI\.$/u,
  );
  assert.equal(
    stallOf(
      { ...moving, since: ago(200), calls: 90, failed: 12 },
      { lastCommitAt: null, uncommitted: 0 },
      { now: NOW },
    ),
    "its step root__finish has run for 3h 20m without finishing, over 90 tool calls with 12 failed. In its worktree it has no commit, and 0 paths are uncommitted",
  );
  assert.equal(stallOf(moving, tree, { now: NOW }), null);
  assert.equal(stallOf({ ...moving, since: null, lastAt: null }, null, { now: NOW }), null);
});

test("stallOf calls a busy run stalled once it has gone three hours without a commit", () => {
  const old = { lastCommitAt: ago(200), uncommitted: 2 };
  assert.equal(
    stallOf(moving, old, { now: NOW, startedAt: ago(240) }),
    "the run has gone 4h 0m without a commit, though its step root__finish is still logging. In its worktree its last commit was 3h 20m ago, and 2 paths are uncommitted",
  );
  assert.match(
    stallOf(moving, { lastCommitAt: null, uncommitted: 0 }, { now: NOW, startedAt: ago(190) }),
    /gone 3h 10m without a commit.*it has no commit/u,
  );
  const fresh = { lastCommitAt: ago(60), uncommitted: 0 };
  assert.equal(stallOf(moving, fresh, { now: NOW, startedAt: ago(240) }), null, "it committed an hour ago");
  assert.equal(stallOf(moving, old, { now: NOW, startedAt: ago(120) }), null, "the run is two hours old");
  assert.equal(stallOf(moving, null, { now: NOW, startedAt: ago(240) }), null, "no worktree to read");
});

// A queue run takes roots until a pick finds none, and each root starts at
// the queue's own pick node. pbi-step's root__pick, inside a root, is not one.
test("a run that took several roots counts its three hours without a commit from its latest pick", () => {
  const rows = [
    { type: "node_start", step: "pick", ts: ago(400) },
    { type: "node_start", step: "root__pick", ts: ago(390) },
    { type: "node_start", step: "pick", ts: ago(100) },
    { type: "node_start", step: "root__pick", ts: ago(95) },
  ];
  assert.equal(progressOf(rows).rootSince, ago(100));
  const old = { lastCommitAt: ago(380), uncommitted: 0 };
  const young = { ...moving, rootSince: ago(100) };
  assert.equal(stallOf(young, old, { now: NOW, startedAt: ago(400) }), null, "the current root is 100 minutes old");
  assert.match(
    stallOf({ ...moving, rootSince: ago(200) }, old, { now: NOW, startedAt: ago(400) }),
    /^the run's current root has gone 3h 20m without a commit, though its step root__finish is still logging\./u,
  );
});

test("an issue a live run picked is working, and stuck once that run stalls", () => {
  const groups = [group(7, "eligible", "Todo"), group(8, "eligible", "Todo")];
  const working = read({ groups, live: [queueRun("cb2356da-1", "build", 7)] });
  assert.equal(rowOf(working, 7).state, "working");
  assert.equal(rowOf(working, 7).run, "cb2356da-1");
  // The run holds the build queue's one slot, so the next root still waits.
  assert.equal(rowOf(working, 8).state, "queued");
  const hung = { ...moving, lastAt: ago(120), waiting: { name: "Bash", title: "dotnet build" } };
  const stalled = read({ groups, live: [queueRun("cb2356da-1", "build", 7, { progress: hung })] });
  assert.equal(rowOf(stalled, 7).state, "stuck");
  assert.match(rowOf(stalled, 7).detail, /run cb2356da took it and is stalled: its step root__finish has logged nothing for 2h 0m/u);
  assert.equal(stalled.queues.find((row) => row.queue === "build").state, "stalled");
  assert.match(rowOf(stalled, 8).detail, /^the build queue cannot run: run cb2356da holds the queue and is stalled/u);
  const idle = queueRun("cb2356da-1", "build", 7, { started_at: ago(300), tree: { lastCommitAt: ago(280), uncommitted: 0 } });
  assert.match(rowOf(read({ groups, live: [idle] }), 7).detail, /is stalled: the run has gone 5h 0m without a commit/u);
});

test("a parked issue is asking while a pbi-ask run is live, and stuck when none is", () => {
  const groups = [group(5, "hold")];
  const issues = [{ number: 5, title: "Five", comments: [parked("Which save format wins?")] }];
  const ask = { id: "ask-1", workflow_name: "pbi-ask", status: "paused", inputs: { issue: "5" }, pick: null, progress: null };
  const asking = rowOf(read({ groups, issues, live: [ask] }), 5);
  assert.equal(asking.state, "asking");
  assert.equal(asking.detail, "Which save format wins?");
  const unasked = rowOf(read({ groups, issues }), 5);
  assert.equal(unasked.state, "stuck");
  assert.equal(unasked.detail, "parked, and nothing is asking you: Which save format wins?");
  assert.equal(unasked.title, "Five");
});

// A wait asks no one on purpose: the build queue's re-ask lifts it once the
// issue it names closes.
test("an issue the resolver holds for another issue waits in line, not stuck", () => {
  const groups = [group(500, "hold")];
  const issues = [{ number: 500, title: "Box rule", comments: [parked(waitPark("#482", "Item 2 builds on #482.").blocked)] }];
  const row = rowOf(read({ groups, issues }), 500);
  assert.equal(row.state, "queued");
  assert.equal(row.detail, "waits for #482 to close, then goes back to its queue: Item 2 builds on #482.");
});

// A quiet hold asks no one: held once it waits in line for its retry, and
// after that retry it is stuck, still with no question.
test("an issue the workflow held is queued for its one retry, then stuck", () => {
  const groups = [group(7, "hold")];
  const held = rowOf(read({ groups, issues: [{ number: 7, title: "Seven", comments: [parked(heldPark("it stopped").blocked)] }] }), 7);
  assert.equal(held.state, "queued");
  assert.equal(held.detail, "held; the build queue's next run tries it again: it stopped");
  const stuck = rowOf(read({ groups, issues: [{ number: 7, title: "Seven", comments: [parked(stuckPark("it stopped").blocked)] }] }), 7);
  assert.equal(stuck.state, "stuck");
  assert.equal(stuck.detail, "stopped again after its retry, so the workflow stopped trying: it stopped");
});

test("an issue no queue will take is stuck, with the reason", () => {
  const groups = [
    group(1, "hold", "In Progress", { reasons: ["issue #1 has unfinished delivery branch codex/1-x without an open pull request"] }),
    group(2, "eligible", "Ready"),
    group(3, "needs-refinement", "Backlog"),
  ];
  const queues = healthy().map((row) =>
    row.queue === "refine" ? { ...row, receipt: fired(5, { status: "skipped", blocker: { kind: "run", id: "0b03b065-a" } }), blocker: { status: "pending" } } : row,
  );
  const result = read({ groups, queues });
  assert.equal(rowOf(result, 1).detail, "held, and no queue will take it: issue #1 has unfinished delivery branch codex/1-x without an open pull request");
  assert.equal(rowOf(result, 2).detail, "its Project status is Ready, which no queue takes");
  assert.match(rowOf(result, 3).detail, /^the refine queue cannot run: every fire is skipped: run 0b03b065/u);
  assert.deepEqual(result.issues.map((row) => row.state), ["stuck", "stuck", "stuck"]);
});

// A follow-up changes no code, so no issue queue takes it (result-follow-up.mjs);
// pbi-follow-up-queue checks it once the issue it follows closes. Its row says
// that, so the Pipeline page does not call it an issue no queue will take.
test("a follow-up waits for the follow-up queue, and is not stuck", () => {
  const followUp = { follows: { repository: null, number: 200 }, line: "Measured: ...", command: "node a.mjs" };
  const groups = [group(121, "eligible", "Todo", { projectStatus: "Todo", followUp })];
  const result = read({ groups });
  assert.deepEqual(
    [rowOf(result, 121).state, rowOf(result, 121).queue, rowOf(result, 121).detail],
    ["queued", null, "a follow-up of #200: pbi-follow-up-queue checks its result once #200 has closed"],
  );
});

// E5 of #162: once the follow-up queue asks the owner it parks the follow-up on
// the question and checks it no more, so the row must say the owner is asked,
// not that the queue will check it.
test("a follow-up the queue asked the owner about is asking, and stuck when no question waits", () => {
  const followUp = { follows: { repository: null, number: 200 }, line: "Measured: ...", command: "node a.mjs" };
  const groups = [group(121, "eligible", "Todo", { projectStatus: "Todo", followUp })];
  const question = "Follow-up #121 did not get its result after #200 closed.";
  const waiting = parked(`The workflow is waiting for your answer to this question: ${question}`);
  const issues = [{ number: 121, title: "Pick timeouts", comments: [waiting] }];
  const inputs = { issue: "121" };
  const ask = { id: "ask-9", workflow_name: "pbi-ask", status: "paused", inputs, pick: null, progress: null };
  const asking = rowOf(read({ groups, issues, live: [ask] }), 121);
  assert.deepEqual([asking.state, asking.run, asking.queue], ["asking", "ask-9", null]);
  assert.match(asking.detail, /did not get its result after #200 closed/u);
  const unasked = rowOf(read({ groups, issues }), 121);
  assert.equal(unasked.state, "stuck");
  assert.match(unasked.detail, /^parked, and nothing is asking you: /u);
  // A question that waits in Archon after the park was deleted by hand is still asked.
  const unparked = [{ number: 121, title: "Pick timeouts", comments: [] }];
  const noPark = rowOf(read({ groups, issues: unparked, live: [ask] }), 121);
  assert.deepEqual([noPark.state, noPark.run], ["asking", "ask-9"]);
});

// write-off on 2026-12-05: closed issues the classifier still held, and a
// chain of blocked issues behind one running root, read as 32 stuck issues.
test("a closed root is done, even while the classifier holds it", () => {
  const groups = [group(64, "hold", null, { reasons: ["trusted pull request head evidence is missing or stale"] })];
  const result = read({ groups, issues: [{ number: 64, state: "CLOSED", title: "Art pass", comments: [] }] });
  assert.deepEqual([result.issues, result.counts.done], [[], 1]);
});

const blockedBy = (issue, ...refs) => refs.map((ref) => `issue #${issue} is blocked by ${ref.includes("/") ? ref : `owner/repo${ref}`}`);

test("a root held only by open blockers or replacements waits for them, and is stuck behind a stuck one", () => {
  const groups = [
    group(88, "in-progress", "In Progress"),
    group(89, "hold", null, { reasons: blockedBy(89, "#88") }),
    group(91, "hold", null, { reasons: [...blockedBy(91, "#89", "other/lib#1303")] }),
    group(60, "hold", null, { reasons: ["issue #60 is superseded by #119"] }),
    group(119, "eligible", "Todo"),
    group(7, "hold", null, { reasons: ["active checkpoint for issue #7 is not explicitly false"] }),
    group(8, "hold", null, { reasons: blockedBy(8, "#7") }),
    group(9, "hold", null, { reasons: blockedBy(9, "#8") }),
  ];
  const issues = [{ number: 119, state: "OPEN", comments: [] }];
  const result = read({ groups, issues, readiness: new Map([[88, { ready: false }]]) });
  assert.deepEqual([rowOf(result, 89).state, rowOf(result, 89).detail], ["queued", "waits for #88 to close"]);
  assert.deepEqual([rowOf(result, 91).state, rowOf(result, 91).detail], ["queued", "waits for #89, other/lib#1303 to close"]);
  assert.deepEqual([rowOf(result, 60).state, rowOf(result, 60).detail], ["queued", "waits for #119 to close"]);
  assert.equal(rowOf(result, 7).state, "stuck");
  assert.deepEqual([rowOf(result, 8).state, rowOf(result, 8).detail], ["stuck", "waits for #7 to close, and #7 cannot close: stuck, or waiting in a circle"]);
  assert.deepEqual([rowOf(result, 9).state, rowOf(result, 9).detail], ["stuck", "waits for #8 to close, and #8 cannot close: stuck, or waiting in a circle"]);
  assert.equal(Object.hasOwn(rowOf(result, 89), "awaits"), false, "the row keeps the shape the Pipeline page reads");
});

test("roots that wait for each other in a circle are stuck", () => {
  const groups = [group(1, "hold", null, { reasons: blockedBy(1, "#2") }), group(2, "hold", null, { reasons: blockedBy(2, "#1") })];
  assert.deepEqual(read({ groups }).issues.map((row) => row.state), ["stuck", "stuck"]);
});

test("a root whose replacements are closed waits for the closure plan when there is one, and is stuck when there are several", () => {
  const closed = (number) => ({ number, state: "CLOSED", comments: [] });
  const one = read({ groups: [group(508, "hold", null, { reasons: ["issue #508 is superseded by #550"] })], issues: [closed(550)] });
  assert.deepEqual(
    [rowOf(one, 508).state, rowOf(one, 508).detail],
    ["queued", "the issue that replaced it is closed, so the merge queue's next closure plan closes it"],
  );
  const reasons = ["issue #60 is superseded by #119", "issue #60 is superseded by #120"];
  const several = read({ groups: [group(60, "hold", null, { reasons })], issues: [closed(119), closed(120)] });
  assert.equal(rowOf(several, 60).state, "stuck");
  assert.match(rowOf(several, 60).detail, /^the 2 issues that replaced it are all closed/u);
});

test("an open issue that is not on the Project is stuck, since no queue sees it", () => {
  const item = (number, repository = "Owner/Repo") => ({ contentType: "Issue", content: { number, repository } });
  const openIssues = [{ number: 1, title: "On the board" }, { number: 585, title: "Off the board" }, { number: 586, title: "Same number elsewhere" }];
  const result = read({ groups: [group(1, "eligible", "Todo")], items: [item(1), item(586, "owner/other")], openIssues });
  assert.deepEqual(
    result.issues.filter((row) => row.state === "stuck").map((row) => [row.issue, row.title, row.detail]),
    [
      [585, "Off the board", "open, but not on the repository's GitHub Project, so no queue sees it"],
      [586, "Same number elsewhere", "open, but not on the repository's GitHub Project, so no queue sees it"],
    ],
  );
  assert.deepEqual(result.counts, { stuck: 2, asking: 0, working: 0, queued: 1, done: 0 });
});

test("a branch checked out in a worktree is working with a live run there, and stuck without one", () => {
  const groups = [group(4, "in-progress", "In Progress")];
  const held = new Map([["codex/4-thing", "C:\\wt\\old"]]);
  const orphan = rowOf(read({ groups, held }), 4);
  assert.equal(orphan.state, "stuck");
  assert.equal(orphan.detail, "its branch codex/4-thing is checked out in C:\\wt\\old, which no live run uses");
  const owner = queueRun("ab12cd34-1", "build", null, { working_path: "c:/WT/old" });
  const owned = rowOf(read({ groups, held, live: [owner] }), 4);
  assert.equal(owned.state, "working");
  assert.match(owned.detail, /^run ab12cd34 has its branch checked out, in step root__finish/u);
});

test("Todo roots behind a root in flight wait while that root moves, and are stuck when it cannot", () => {
  const behind = group(9, "eligible", "Todo");
  const moved = read({ groups: [group(3, "in-progress", "In Progress", { inFlight: "codex/3-x" }), behind] });
  assert.equal(rowOf(moved, 9).state, "queued");
  assert.equal(rowOf(moved, 9).detail, "waits for the build queue, after #3's unfinished branch");
  const blocked = read({ groups: [group(3, "hold", "In Progress", { inFlight: "codex/3-x" }), behind] });
  assert.equal(rowOf(blocked, 9).state, "stuck");
  assert.equal(rowOf(blocked, 9).detail, "waits behind #3's unfinished branch, and #3 is stuck");
});

test("the ledger sorts stuck first, counts done roots, and lists pulls no issue owns", () => {
  const groups = [group(1, "eligible", "Todo"), group(2, "complete", "Done"), group(3, "eligible", "Ready"), group(4, "in-progress", "In Progress")];
  const pulls = [
    { number: 40, state: "open", head: { ref: "codex/4-thing" } },
    { number: 41, state: "closed", head: { ref: "codex/1-old" } },
  ];
  const result = read({ groups, pulls, unlinked: [{ number: 518, headRef: "dependabot/x" }], readiness: new Map([[4, { ready: true }]]) });
  assert.deepEqual(
    result.issues.map((row) => [row.issue, row.state, row.queue, row.pull]),
    [
      [3, "stuck", null, null],
      [1, "queued", "build", null],
      [4, "queued", "merge", 40],
    ],
  );
  assert.deepEqual(result.counts, { stuck: 1, asking: 0, working: 0, queued: 2, done: 1 });
  assert.deepEqual(result.pulls, [{ number: 518, headRef: "dependabot/x", detail: "no issue owns it, so no queue will review or merge it" }]);
});

test("bindingsOf keeps the pbi bindings of one repository, with each queue's flow", () => {
  const file = (resource, inputs = {}) =>
    JSON.stringify({
      binding: { bindingId: `id-${resource}`, resource, launch: { cwd: "C:/repo", workflowName: "pbi-build-queue", inputs } },
      schedule: { intervalSeconds: 1800 },
    });
  const found = bindingsOf(
    [
      file("pbi:github.com/owner/repo:build", { flow: "spec" }),
      file("pbi:github.com/owner/repo:refine"),
      file("pbi:github.com/owner/other:build"),
      file("cleanup:owner/repo"),
      "{not json",
    ],
    "owner/repo",
  );
  const shared = { workflow: "pbi-build-queue", cwd: "C:/repo", intervalSeconds: 1800 };
  assert.deepEqual(found, [
    { ...shared, queue: "build", name: "id-pbi:github.com/owner/repo:build", resource: "pbi:github.com/owner/repo:build", flow: "spec" },
    { ...shared, queue: "refine", name: "id-pbi:github.com/owner/repo:refine", resource: "pbi:github.com/owner/repo:refine", flow: "" },
  ]);
});

test("a queue that a dispatch run starts is silent only when the dispatch binding's fires stop", () => {
  const file = (queue, workflow, interval) =>
    JSON.stringify({
      binding: {
        bindingId: `o-${queue}`,
        resource: `pbi:github.com/owner/repo:${queue}`,
        launch: { cwd: "C:/repo", workflowName: workflow },
      },
      schedule: { intervalSeconds: interval },
    });
  const bindings = bindingsOf(
    [file("merge", "pbi-merge-queue", 900), file("build", "pbi-build-queue", 900), file("dispatch", "pbi-dispatch", 900)],
    "owner/repo",
  );
  const { binding: stage, driver } = triggerOf(bindings, "merge");
  assert.equal(driver.name, "o-dispatch");
  assert.equal(stage.name, "o-merge");
  assert.equal(stage.workflow, "pbi-merge-queue");
  // The merge queue's own binding last fired two hours ago, because the dispatch run found no root, and the
  // dispatch binding fired five minutes ago: the queue can start.
  const state = (receipt) => queueState({ queue: "merge", binding: stage, receipt, blocker: null }, [], NOW);
  assert.equal(state(fired(5)).state, "idle");
  assert.equal(state(fired(46)).state, "silent");
  assert.match(state(fired(46)).detail, /last fired 0h ago/u);
});

test("a queue with no dispatch binding keeps its own binding for its fires", () => {
  const own = binding("build");
  assert.deepEqual(triggerOf([own], "build"), { binding: own, driver: own });
  assert.deepEqual(triggerOf([own], "merge"), { binding: null, driver: null });
  const dispatch = { queue: "dispatch", name: "d", workflow: "pbi-dispatch", intervalSeconds: 900 };
  assert.deepEqual(triggerOf([dispatch], "build"), { binding: null, driver: null });
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { lineup } from "./ahead.mjs";
import { pickFrom } from "./pbi.mjs";
import { classify } from "./queue.mjs";
import { queueOf } from "./route.mjs";

const { REFINED_BODY } = await importDodGuard("lib", "refined-body.test-support.mjs");

const REPO = "o/r";
const ref = (number, state = "open") => ({ repository: REPO, number, state });
const item = (number, status) => ({
  id: `I${number}`,
  contentType: "Issue",
  repository: REPO,
  content: { number, repository: REPO },
  fields: [
    { name: "Status", value: status },
    { name: "Parent issue", value: null },
    { name: "Linked pull requests", value: [] },
  ],
});
const issue = (number, over = {}) => ({
  number,
  repository: REPO,
  state: "open",
  state_reason: null,
  title: `issue ${number}`,
  body: "",
  parent: null,
  children: [],
  blockedBy: [],
  comments: [],
  ...over,
});
const supersedes = (numbers) => `Idea.\n\n## Implementation notes\n\n### supersedes\n\n\`\`\`json\n${JSON.stringify(numbers)}\n\`\`\`\n`;

// Write-off's milestones as they stood on 2026-12-05, cut down. Milestone 2
// (#58) is a Backlog parent whose sub-issues are refined: #88 is being built,
// #89 waits for it. Milestone 3 (#59) waits for milestone 2, and milestone
// 4's #119 waits for milestone 3. Milestone 6 (#62) was split into #94, which
// was refined out of order behind milestone 5 (#61), and #95, which waits
// for #94. Milestone 7's #118 waits for milestone 6.
function milestones({ status = {}, closed = [] } = {}) {
  const statuses = { 58: "Backlog", 88: "In Progress", 89: "Todo", 59: "Backlog", 119: "Backlog", 61: "Backlog", 62: "Todo", 94: "Todo", 95: "Backlog", 118: "Backlog", ...status };
  const shut = (found) => (closed.includes(found.number) ? { ...found, state: "closed", state_reason: "completed" } : found);
  const blockers = (...numbers) => numbers.map((number) => ref(number, closed.includes(number) ? "closed" : "open"));
  return {
    repository: REPO,
    defaultBranch: "main",
    today: "2026-12-05",
    items: Object.entries(statuses).map(([number, value]) => item(Number(number), value)),
    issues: [
      issue(58, { children: [ref(88), ref(89)] }),
      issue(88, { body: REFINED_BODY, parent: ref(58) }),
      issue(89, { body: REFINED_BODY, parent: ref(58), blockedBy: blockers(88) }),
      issue(59, { body: statuses[59] === "Backlog" ? "" : REFINED_BODY, blockedBy: blockers(58) }),
      issue(119, { blockedBy: blockers(59) }),
      issue(61),
      issue(62, { body: REFINED_BODY }),
      issue(94, { body: supersedes([62]), blockedBy: blockers(61) }),
      issue(95, { body: supersedes([62]), blockedBy: blockers(94) }),
      issue(118, { blockedBy: blockers(62) }),
    ].map(shut),
    pullRequests: [],
    branches: [{ name: "codex/88-hauler", openPullRequest: true }],
  };
}

const ahead = (taken) => classify(taken, { repository: REPO }).groups.filter((group) => group.ahead).map((group) => group.rootIssueNumber);

test("an issue is next to build once its own work is refined and nothing outside it blocks it", () => {
  const line = lineup(milestones());
  // Milestone 2's sub-issues are refined, and #89 waits only for its sibling.
  assert.equal(line.nextToBuild(58), true);
  // Milestone 3 is not refined yet, and #94 is refined but waits for milestone 5.
  assert.equal(line.nextToBuild(59), false);
  assert.equal(line.nextToBuild(94), false);
  // A split epic is next once the issues it was split into are: #95 is in
  // Backlog, and #94 waits outside the split. Its own Todo status counts for nothing.
  assert.equal(line.nextToBuild(62), false);
  assert.equal(line.nextToBuild(ref(7, "closed")), true, "a closed blocker never holds anything");
  assert.equal(line.nextToBuild({ repository: "o/other", number: 58, state: "open" }), false);
  assert.equal(line.nextToBuild(404), false, "an issue the snapshot does not hold");
  assert.deepEqual(line.notNext([ref(58), ref(59), ref(94, "closed"), { repository: "o/other", number: 3, state: "open" }]), ["#59", "o/other#3"]);
});

// The owner asked on 2026-12-05 that refinement stay one milestone ahead. A
// rule that counted any refined blocker would refine milestone 4 as soon as
// milestone 3 was, then milestone 5, and so on to the last.
test("the refine queue takes a held Backlog root only one step ahead of the build", () => {
  const today = milestones();
  assert.deepEqual(ahead(today), [59], "only milestone 3, behind milestone 2, which is being built");
  const groups = new Map(classify(today, { repository: REPO }).groups.map((group) => [group.rootIssueNumber, group]));
  assert.equal(queueOf(groups.get(59)), "refine");
  assert.match(groups.get(59).ahead, /^#59 waits only for #58, which the build queue can take next/u);
  for (const held of [119, 95, 118]) {
    assert.equal(queueOf(groups.get(held)), "held", `#${held}`);
  }

  // Milestone 3 refined while milestone 2 is still open: milestone 4 waits.
  const refined = milestones({ status: { 59: "Todo" } });
  assert.deepEqual(ahead(refined), []);
  // Milestone 2 delivered: milestone 3 is next to build, so milestone 4 is refined.
  const delivered = milestones({ status: { 59: "Todo", 58: "Done", 88: "Done", 89: "Done" }, closed: [58, 88, 89] });
  assert.deepEqual(ahead(delivered), [119]);
  // Milestone 2's sub-issues merged while #58 itself still waits in Backlog
  // for the closure walk: its work is done, so milestone 4 is refined already.
  const merged = milestones({ status: { 59: "Todo", 88: "Done", 89: "Done" }, closed: [88, 89] });
  assert.equal(lineup(merged).nextToBuild(58), true);
  assert.deepEqual(ahead(merged), [119]);
});

// The gate after refine-spec and the refine queue read one rule, so a spec
// the gate leaves waiting is never taken again until its blocker is next.
test("the gate waits on exactly the blockers that keep the refine queue from a root", () => {
  for (const blocker of [58, 59, 94, 62]) {
    const taken = milestones();
    taken.issues.push(issue(200, { blockedBy: [ref(blocker)] }));
    taken.items.push(item(200, "Backlog"));
    const group = classify(taken, { repository: REPO }).groups.find(({ rootIssueNumber }) => rootIssueNumber === 200);
    const waits = lineup(taken).notNext([ref(blocker)]);
    assert.equal(queueOf(group), waits.length > 0 ? "held" : "refine", `behind #${blocker}`);
  }
});

// The refine queue's deadlock on write-off, 2026-12-05: a root in flight
// waits for a Backlog issue, the build queue starts no other Todo root while
// it waits, and the refine gate counted those Todo roots and stayed shut, so
// nothing could ever move. A level deeper, the root waits for an issue that
// waits for another unrefined one.
function inFlight({ six = "Backlog", seven = "Backlog" } = {}) {
  return {
    repository: REPO,
    defaultBranch: "main",
    today: "2026-12-05",
    items: [item(5, "Todo"), item(6, six), item(7, seven), item(10, "Todo"), item(11, "Todo")],
    issues: [
      issue(5, { body: REFINED_BODY, blockedBy: [ref(6)] }),
      issue(6, { body: six === "Backlog" ? "" : REFINED_BODY, blockedBy: [ref(7)] }),
      issue(7, { body: seven === "Backlog" ? "" : REFINED_BODY }),
      issue(10, { body: REFINED_BODY }),
      issue(11, { body: REFINED_BODY }),
    ],
    pullRequests: [],
    branches: [{ name: "codex/5-boxes", openPullRequest: false }],
  };
}
const read = (taken, todoLimit) => ({
  classified: classify(taken, { repository: REPO }),
  verdicts: new Map(),
  held: new Map(),
  preview: false,
  todoLimit,
  mergeLimit: 3,
});

test("a root in flight waits for its blockers' own blockers too", () => {
  const five = classify(inFlight(), { repository: REPO }).groups.find(({ rootIssueNumber }) => rootIssueNumber === 5);
  assert.deepEqual([five.inFlight, five.awaits], ["codex/5-boxes", [6, 7]]);
});

test("the refine queue refines what a root in flight waits for, even at todo_limit", () => {
  // Two Todo roots wait behind #5, at todo_limit 2. #6 waits for #7, so #7 goes first.
  const picked = pickFrom("refine", read(inFlight(), 2));
  assert.deepEqual([picked.state, picked.issue], ["picked", 7]);
  // With nothing in flight waiting for it, the gate still holds Backlog back.
  const settled = inFlight();
  settled.branches = [];
  const idle = pickFrom("refine", read(settled, 2));
  assert.deepEqual([idle.state, idle.issue], ["idle", null]);
  assert.match(idle.reason, /at or above todo_limit 2/u);
  // Below the limit, the awaited issue still comes before the rest of Backlog.
  assert.equal(pickFrom("refine", read(inFlight(), 9)).issue, 7);
});

test("the build queue starts what a root in flight waits for, a level down too", () => {
  // #7 refined and in Todo: #6 waits for it, and #5 for #6.
  const picked = pickFrom("build", read(inFlight({ seven: "Todo" }), 8));
  assert.deepEqual([picked.state, picked.issue], ["picked", 7]);
  // Then #6 is refined one step ahead of #7, which the build queue can take next.
  assert.equal(pickFrom("refine", read(inFlight({ seven: "Todo" }), 8)).issue, 6);
});

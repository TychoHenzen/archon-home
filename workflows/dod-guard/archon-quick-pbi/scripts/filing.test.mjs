import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { createdOf, fileStep, refineFlowOf } from "./filing.mjs";

const PBI = [
  "# Add a dark theme",
  "",
  "## Idea",
  "",
  "The dashboard can be switched to a dark theme.",
  "",
  "## Context",
  "",
  "The interview contract from quick-pbi.",
  "",
  "### Request",
  "",
  "> add dark mode",
  "",
  "```bash",
  "## not a heading inside a fence",
  "```",
  "",
].join("\n");

const PROJECT = { ownerLogin: "o", basePath: "users/o", number: 2, title: "p" };
const FIELDS = [
  { id: 1, node_id: "PVTF_title", name: "Title" },
  {
    id: 2,
    node_id: "PVTSSF_status",
    name: "Status",
    options: [
      { id: "aa", name: { raw: "Backlog" } },
      { id: "bb", name: { raw: "Todo" } },
    ],
  },
];
const ok = (stdout) => ({ status: 0, stdout: typeof stdout === "string" ? stdout : JSON.stringify(stdout), stderr: "" });
const failed = (stderr) => ({ status: 1, stdout: "", stderr });

function itemsReply(item) {
  const nodes = item ? [{ fullDatabaseId: item.itemId, project: { number: 2, owner: { login: "O" } }, fieldValueByName: item.status ? { name: item.status } : {} }] : [];
  const other = { fullDatabaseId: "9", project: { number: 3, owner: { login: "o" } }, fieldValueByName: { name: "Done" } };
  const issue = { fullDatabaseId: "6543", url: "https://github.com/o/r/issues/7", projectItems: { nodes: [other, ...nodes], pageInfo: { hasNextPage: false } } };
  return ok({ data: { repository: { issue } } });
}

// A fake GitHub. `items` answers each projectItems read in turn, and every
// call is kept so a test can count the writes.
function fakeGitHub({ items = [null], add = ok({ id: 555 }), status = ok({ mutations: [] }), listed = [] } = {}) {
  const calls = [];
  const reads = [...items];
  const run = (command, args) => {
    calls.push([command, ...args]);
    const joined = args.join(" ");
    if (command === process.execPath) {
      return joined.includes("linked-project.mjs") ? ok({ outcome: "resolved", project: PROJECT }) : status;
    }
    if (joined.startsWith("issue create")) {
      return ok("https://github.com/o/r/issues/7\n");
    }
    if (joined.startsWith("issue list")) {
      return ok(listed);
    }
    if (joined.startsWith("api graphql")) {
      return itemsReply(reads.length > 1 ? reads.shift() : reads[0]);
    }
    if (joined.startsWith("api -X POST")) {
      return add;
    }
    if (joined.includes("/fields")) {
      return ok(FIELDS);
    }
    throw new Error(`unexpected call: ${command} ${joined}`);
  };
  const count = (prefix) => calls.filter((call) => call.slice(1).join(" ").startsWith(prefix)).length;
  const statusWrites = () => calls.filter((call) => call[0] === process.execPath && call[1].includes("project-status.mjs"));
  return { run, calls, count, statusWrites };
}

function pbiDir(t, text = PBI) {
  const dir = scratch(t, "quick-pbi-filing-");
  writeFileSync(join(dir, "pbi.md"), text);
  return dir;
}

const settledInterview = { state: "done" };
const fileIn = (gh, dir, given = "", flow = "plan") =>
  fileStep(gh.run, { dir, repository: "o/r", given, interview: settledInterview, flow });

function bindingIn(dir, name, resource, inputs) {
  const launch = { workflowName: "pbi-refine-queue", inputs };
  writeFileSync(join(dir, name), JSON.stringify({ version: 1, binding: { bindingId: name, resource, launch } }));
}

test("a settled PBI is filed once, added to the Project and set to Backlog", (t) => {
  const dir = pbiDir(t);
  const gh = fakeGitHub();
  const verdict = fileIn(gh, dir);
  assert.deepEqual(verdict, {
    state: "filed",
    issue: 7,
    refine: true,
    url: "https://github.com/o/r/issues/7",
    reason: "filed as #7 in Backlog",
  });
  assert.equal(gh.count("issue create"), 1);
  const create = gh.calls.find((call) => call[1] === "issue");
  assert.equal(create[create.indexOf("--title") + 1], "Add a dark theme");
  assert.match(readFileSync(create[create.indexOf("--body-file") + 1], "utf8"), /^## Idea/u);
  const add = gh.calls.find((call) => call.includes("POST"));
  assert.deepEqual(add.slice(-5), ["users/o/projectsV2/2/items", "-f", "type=Issue", "-F", "id=6543"]);
  assert.deepEqual(gh.statusWrites()[0].slice(2), ["o", "2", "PVTSSF_status", "aa", "Backlog", "555"]);
  assert.deepEqual(JSON.parse(readFileSync(createdOf(dir), "utf8")), { title: "Add a dark theme", issue: 7 });
});

test("a resumed filing reuses the recorded issue and creates no second one", (t) => {
  const dir = pbiDir(t);
  writeFileSync(createdOf(dir), JSON.stringify({ title: "Add a dark theme", issue: 7 }));
  const gh = fakeGitHub({ items: [{ itemId: "555", status: "Backlog" }] });
  assert.equal(fileIn(gh, dir).issue, 7);
  assert.equal(gh.count("issue create"), 0);
  assert.equal(gh.count("api -X POST"), 0);
});

test("a create that died before its record finds the issue by title instead of creating again", (t) => {
  const dir = pbiDir(t);
  writeFileSync(createdOf(dir), JSON.stringify({ title: "Add a dark theme", issue: null }));
  const listed = [
    { number: 7, title: " add a DARK theme " },
    { number: 9, title: "Add a dark theme toggle" },
  ];
  const gh = fakeGitHub({ listed });
  assert.equal(fileIn(gh, dir).issue, 7);
  assert.equal(gh.count("issue create"), 0);
  writeFileSync(createdOf(dir), JSON.stringify({ title: "Add a dark theme", issue: null }));
  const twice = fakeGitHub({ listed: [listed[0], { number: 8, title: "Add a dark theme" }] });
  assert.throws(() => fileIn(twice, dir), /2 open issues carry that title/u);
  assert.equal(twice.count("issue create"), 0);
});

test("an issue the Project's auto-add already took gets no add, only its Status", (t) => {
  const gh = fakeGitHub({ items: [{ itemId: "777", status: "Todo" }] });
  fileIn(gh, pbiDir(t));
  assert.equal(gh.count("api -X POST"), 0);
  assert.equal(gh.statusWrites()[0].at(-1), "777");
});

test("an add that loses the race to auto-add reads the item back and sets its Status", (t) => {
  const add = failed("gh: Content already exists in this project (HTTP 422)");
  const gh = fakeGitHub({ items: [null, { itemId: "888", status: null }], add });
  assert.equal(fileIn(gh, pbiDir(t)).state, "filed");
  assert.equal(gh.count("api graphql"), 2);
  assert.equal(gh.statusWrites()[0].at(-1), "888");
  const lost = fakeGitHub({ items: [null], add });
  assert.throws(() => fileIn(lost, pbiDir(t)), /said #7 is in it, but the issue has no item there/u);
});

test("a Status write whose readback fails stops the filing with the script's reason", (t) => {
  const status = failed("Project item 555 readback did not include one non-contradictory Status field/value.");
  const gh = fakeGitHub({ status });
  assert.throws(() => fileIn(gh, pbiDir(t)), /setting item 555 to Backlog failed: Project item 555 readback/u);
  const refused = fakeGitHub({ add: failed("gh: Resource not accessible (HTTP 403)") });
  assert.throws(() => fileIn(refused, pbiDir(t)), /adding the issue to Project 2 failed: gh: Resource not accessible/u);
});

test("a PBI file that breaks the layout is a failed filing with no GitHub write", (t) => {
  const gh = fakeGitHub();
  const verdict = fileIn(gh, pbiDir(t, "no title\n"));
  assert.deepEqual([verdict.state, verdict.issue], ["failed", null]);
  assert.match(verdict.reason, /does not start with a '# <title>' line/u);
  assert.equal(gh.count("issue create"), 0);
});

test("an interview that did not settle files nothing and calls nothing", (t) => {
  const gh = fakeGitHub();
  const verdict = fileStep(gh.run, { dir: pbiDir(t), repository: "o/r", given: "", interview: { state: "blocked" } });
  assert.deepEqual([verdict.state, verdict.reason], ["skipped", "the interview did not settle"]);
  assert.equal(gh.calls.length, 0);
});

test("a given issue is read on the Project, and refined first only from Backlog or no Status", (t) => {
  const dir = scratch(t, "quick-pbi-given-");
  const given = (item) => {
    const gh = fakeGitHub({ items: [item] });
    const verdict = fileIn(gh, dir, "12");
    assert.equal(gh.count("issue create") + gh.count("api -X POST") + gh.statusWrites().length, 0);
    return verdict;
  };
  assert.deepEqual(given({ itemId: "1", status: "Todo" }), {
    state: "given",
    issue: 12,
    refine: false,
    url: "https://github.com/o/r/issues/7",
    reason: "#12 is in Todo",
  });
  assert.equal(given({ itemId: "1", status: "Backlog" }).reason, "#12 is in Backlog, so it is refined first");
  assert.equal(given({ itemId: "1", status: null }).refine, true);
  const missing = given(null);
  assert.deepEqual([missing.state, missing.reason], ["failed", "#12 is not on Project 2"]);
});

test("refineFlowOf reads the flow from the repository's refine binding, and plan without one", (t) => {
  const triggers = scratch(t, "quick-pbi-triggers-");
  assert.equal(refineFlowOf("O/R", join(triggers, "missing")), "plan");
  bindingIn(triggers, "r-pbi-build-queue.json", "pbi:github.com/O/R:build", { flow: "spec" });
  bindingIn(triggers, "other-pbi-refine-queue.json", "pbi:github.com/o/other:refine", { flow: "spec" });
  assert.equal(refineFlowOf("O/R", triggers), "plan");
  bindingIn(triggers, "r-pbi-refine-queue.json", "pbi:github.com/O/R:refine", { flow: "spec" });
  assert.equal(refineFlowOf("o/r", triggers), "spec");
  bindingIn(triggers, "r-pbi-refine-queue.json", "pbi:github.com/O/R:refine", {});
  assert.equal(refineFlowOf("O/R", triggers), "plan");
  writeFileSync(join(triggers, "broken.json"), "{");
  assert.throws(() => refineFlowOf("O/R", triggers), /the trigger binding broken\.json cannot be read/u);
});

test("in a spec repository the run files or reads the issue but leaves its refinement to the refine queue", (t) => {
  const dir = pbiDir(t);
  const filed = fileIn(fakeGitHub(), dir, "", "spec");
  assert.deepEqual([filed.state, filed.refine], ["filed", false]);
  assert.equal(filed.reason, "filed as #7 in Backlog, where the refine queue writes its spec and asks you to approve its examples");
  const given = (status) => fileIn(fakeGitHub({ items: [{ itemId: "1", status }] }), dir, "12", "spec");
  const backlog = given("Backlog");
  assert.deepEqual([backlog.state, backlog.refine], ["given", false]);
  assert.equal(backlog.reason, "#12 is in Backlog, so the refine queue writes its spec and asks you to approve its examples");
  assert.equal(given(null).refine, false);
  assert.deepEqual([given("Todo").refine, given("Todo").reason], [false, "#12 is in Todo"]);
});

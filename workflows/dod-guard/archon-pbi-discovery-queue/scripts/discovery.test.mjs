import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { discoveriesOf, recordOf, renderComment } from "../../archon-pbi/scripts/discoveries.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { applyDecisions, checkDecisions, gather, issueTextOf } from "./discovery.mjs";

const record = (title) => recordOf("x.json", JSON.stringify({ title, where: ["src/a.ts:1"], evidence: "e", effect: "none visible" }));
const recordComment = (id, issue, records, association = "OWNER") => ({
  id,
  author_association: association,
  body: renderComment({ run: `run-${id}`, queue: "build", issue, left: 0, records }),
});
const decided = { outcome: "drop", issue: null, reason: "fixed", run: "old", sha: "s" };

const ok = (stdout) => ({ status: 0, stdout: typeof stdout === "string" ? stdout : JSON.stringify(stdout), stderr: "" });
const PROJECT = { ownerLogin: "o", basePath: "users/o", number: 2, title: "p" };
const FIELDS = [{ id: 2, node_id: "PVTSSF_status", name: "Status", options: [{ id: "aa", name: { raw: "Backlog" } }] }];

// A fake GitHub holding issue comments by issue number. Edits replace the
// comment in place, so a later read sees what apply wrote.
function fakeGitHub({ comments = {}, labelled = [], states = {}, earlier = [] } = {}) {
  const calls = [];
  const byId = new Map(Object.values(comments).flat().map((comment) => [comment.id, comment]));
  const run = (command, args) => {
    calls.push([command, ...args]);
    const joined = args.join(" ");
    if (command === process.execPath) {
      return joined.includes("linked-project.mjs") ? ok({ project: PROJECT }) : ok({});
    }
    if (joined.startsWith("issue list --repo o/r --label")) {
      return ok(labelled.map((number) => ({ number })));
    }
    if (joined.startsWith("issue list --repo o/r --author")) {
      return ok(earlier);
    }
    if (joined.startsWith("api --paginate --slurp")) {
      const issue = Number(/issues\/(\d+)\/comments/u.exec(joined)[1]);
      return ok([(comments[issue] ?? []).map(({ id }) => byId.get(id) ?? { id })]);
    }
    if (joined.startsWith("issue view")) {
      return ok({ state: states[args[2]] ?? "OPEN" });
    }
    if (joined.startsWith("issue create")) {
      return ok("https://github.com/o/r/issues/40\n");
    }
    if (joined.startsWith("api -X PATCH")) {
      const id = Number(/comments\/(\d+)/u.exec(joined)[1]);
      byId.set(id, { ...byId.get(id), body: JSON.parse(readFileSync(args.at(-1), "utf8")).body });
      return ok({ id });
    }
    if (joined.startsWith("api -X POST")) {
      return ok({ id: 1 });
    }
    if (/^api repos\/o\/r\/issues\/comments\/\d+$/u.test(joined)) {
      return ok(byId.get(Number(joined.split("/").at(-1))));
    }
    if (joined.startsWith("api graphql")) {
      const issue = { fullDatabaseId: "1", url: "u", projectItems: { nodes: [], pageInfo: { hasNextPage: false } } };
      return ok({ data: { repository: { issue } } });
    }
    if (joined.includes("/fields")) {
      return ok(FIELDS);
    }
    if (joined.startsWith("issue edit")) {
      return ok("");
    }
    throw new Error(`unexpected call: ${command} ${joined}`);
  };
  const count = (prefix) => calls.filter((call) => call.slice(1).join(" ").startsWith(prefix)).length;
  return { run, calls, count, comment: (id) => byId.get(id) };
}

test("gather takes undecided records from trusted comments and names settled and damaged issues", () => {
  const comments = {
    12: [recordComment(100, 12, [record("A"), { ...record("B"), decision: decided }]), recordComment(101, 12, [record("C")], "NONE")],
    15: [recordComment(200, 15, [{ ...record("D"), decision: decided }])],
    18: [{ id: 300, author_association: "OWNER", body: "## Discoveries\n\n<!-- pbi-discoveries -->\n\nno block" }],
  };
  const found = gather(fakeGitHub({ comments, labelled: [18, 15, 12] }).run, { repository: "o/r" });
  assert.deepEqual(
    found.records.map(({ ref, title, run }) => [ref, title, run]),
    [["12/100/0", "A", "run-100"]],
  );
  assert.deepEqual(found.settled, [15]);
  assert.match(found.damaged[0], /^#18 comment 300: its records block is missing/u);
});

const QUEUE = {
  repository: "o/r",
  base: { branch: "main", sha: "abc123" },
  records: [
    { ref: "12/100/0", issue: 12, run: "run-100", queue: "build", ...record("A") },
    { ref: "12/100/1", issue: 12, run: "run-100", queue: "build", ...record("B") },
    { ref: "15/200/0", issue: 15, run: "run-200", queue: "merge", ...record("C") },
  ],
};
const blank = { title: "", idea: "", context: "", questions: [], issue: 0, comment: "" };
const FILE = {
  ...blank,
  key: "retry-flag-comment",
  refs: ["12/100/0", "12/100/1"],
  outcome: "file",
  reason: "real at main and not tracked",
  title: "Cleanup: sync comments",
  idea: "The sync comments match the flags cli.ts parses.",
  context: "src/a.ts:1 names --retries.\n## Not a section",
  questions: ["(Low) Rename or remove the flag?"],
};
const TRACK = { ...blank, key: "known-sync-gap", refs: ["15/200/0"], outcome: "track", reason: "#20 covers it", issue: 20, comment: "Also at src/a.ts:1" };
const check = (decisions) => checkDecisions(QUEUE, decisions, issueTextOf(QUEUE));

test("checkDecisions wants every ref decided once and each outcome complete", () => {
  assert.deepEqual(check([FILE, TRACK]), []);
  assert.deepEqual(check([FILE]), ["no decision covers 15/200/0"]);
  assert.deepEqual(check([FILE, { ...TRACK, refs: ["15/200/0", "12/100/0"] }]), ["12/100/0 is decided by both retry-flag-comment and known-sync-gap"]);
  assert.deepEqual(check([FILE, { ...TRACK, key: "retry-flag-comment" }]), ["retry-flag-comment: the key is used twice"]);
  assert.deepEqual(check([FILE, { ...TRACK, issue: 0 }]), ["known-sync-gap: a tracked discovery needs the open issue's number"]);
  assert.deepEqual(check([{ ...FILE, idea: " " }, TRACK]), ["retry-flag-comment: a filed discovery needs its idea and context"]);
  assert.deepEqual(check([FILE, { ...TRACK, refs: ["15/200/0", "9/9/9"] }]), ["known-sync-gap: 9/9/9 is not in the queue"]);
  assert.match(check([{ ...FILE, key: "Bad Key" }, TRACK])[0], /key must be 3 to 81 lowercase/u);
  assert.deepEqual(check("nope"), ["decisions.json has no decisions list"]);
});

test("a filed discovery is laid out for refinement, with its markers and where it came from", () => {
  const { title, body, problem } = issueTextOf(QUEUE)(FILE);
  assert.equal(problem, "");
  assert.equal(title, "Cleanup: sync comments");
  assert.match(body, /^<!-- pbi-discovery 12\/100\/0 -->\n<!-- pbi-discovery 12\/100\/1 -->\n## Idea\n/u);
  assert.match(body, /\n### Not a section\n/u);
  assert.match(body, /Found by #12 \(pbi-build-queue run run-100\), and checked against main at abc123/u);
  assert.match(body, /\n## Open questions\n\n- \(Low\) Rename or remove the flag\?$/u);
});

function github() {
  const comments = {
    12: [recordComment(100, 12, [record("A"), record("B")])],
    15: [recordComment(200, 15, [record("C"), record("E")])],
  };
  return fakeGitHub({ comments });
}

test("apply files, tracks and writes each decision back, and unlabels a settled issue", (t) => {
  const gh = github();
  const written = applyDecisions(gh.run, { repository: "o/r", queue: QUEUE, decisions: [FILE, TRACK], runId: "d1", scratch: scratch(t) });
  assert.deepEqual(written, {
    filed: [{ key: "retry-flag-comment", issue: 40 }],
    tracked: [{ key: "known-sync-gap", issue: 20 }],
    dropped: [],
  });
  assert.equal(gh.count("issue create"), 1);
  const statusWrite = gh.calls.find((call) => call[0] === process.execPath && call[1].includes("project-status.mjs"));
  assert.equal(statusWrite.at(-2), "Backlog");
  const first = discoveriesOf(gh.comment(100)).data.records.map(({ decision }) => decision);
  assert.deepEqual(first[0], { outcome: "file", issue: 40, reason: "real at main and not tracked", run: "d1", sha: "abc123" });
  assert.equal(first[1].issue, 40);
  const second = discoveriesOf(gh.comment(200)).data.records.map(({ decision }) => decision?.outcome ?? null);
  assert.deepEqual(second, ["track", null]);
  assert.equal(gh.count("issue edit 12 --repo o/r --remove-label"), 1);
  assert.equal(gh.count("issue edit 15 --repo o/r --remove-label"), 0);
});

test("a failed check writes nothing, and a filing found by its marker is not filed again", (t) => {
  const closed = fakeGitHub({ states: { 20: "CLOSED" } });
  assert.throws(
    () => applyDecisions(closed.run, { repository: "o/r", queue: QUEUE, decisions: [FILE, TRACK], runId: "d1", scratch: scratch(t) }),
    /nothing was written: known-sync-gap is tracked by #20, which is not open/u,
  );
  assert.equal(closed.calls.filter((call) => /create|PATCH|POST|edit/u.test(call.join(" "))).length, 0);
  const comments = github();
  const resumed = fakeGitHub({
    comments: { 12: [comments.comment(100)], 15: [comments.comment(200)] },
    earlier: [{ number: 33, body: "<!-- pbi-discovery 12/100/1 -->\n## Idea" }],
  });
  const written = applyDecisions(resumed.run, { repository: "o/r", queue: QUEUE, decisions: [FILE, TRACK], runId: "d2", scratch: scratch(t) });
  assert.equal(written.filed[0].issue, 33);
  assert.equal(resumed.count("issue create"), 0);
});

// Both counts are read before anything else, so a bad value stops collect
// before it reads the Project or any comment.
test("collect wants --waiting-limit and --limit as whole numbers above 0", (t) => {
  const cwd = scratch(t);
  const script = fileURLToPath(new URL("./discovery.mjs", import.meta.url));
  const collect = (...args) => spawnSync(process.execPath, [script, "collect", "--repository=o/r", `--dir=${cwd}`, ...args], { cwd, encoding: "utf8" });
  assert.match(collect().stderr, /--waiting-limit must be a whole number above 0, not undefined/u);
  assert.match(collect("--waiting-limit=-1").stderr, /--waiting-limit must be a whole number above 0, not -1/u);
  assert.match(collect("--waiting-limit=16", "--limit=0").stderr, /--limit must be a whole number above 0, not 0/u);
});

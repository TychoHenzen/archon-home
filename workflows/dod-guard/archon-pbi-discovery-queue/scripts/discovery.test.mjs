import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { discoveriesOf, recordOf, renderComment } from "../../archon-pbi/scripts/discoveries.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { applyDecisions, checkDecisions, gather, issueTextOf, openHousekeeping } from "./discovery.mjs";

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

// A fake GitHub holding issue comments by issue number, in any repository.
// Edits replace the comment in place, so a later read sees what apply wrote.
// `housekeeping` lists each repository's open combined housekeeping issues.
function fakeGitHub({ comments = {}, labelled = [], states = {}, earlier = [], housekeeping = {} } = {}) {
  const calls = [];
  const posted = [];
  const byId = new Map(Object.values(comments).flat().map((comment) => [comment.id, comment]));
  const run = (command, args) => {
    calls.push([command, ...args]);
    const joined = args.join(" ");
    if (command === process.execPath) {
      return joined.includes("linked-project.mjs") ? ok({ project: PROJECT }) : ok({});
    }
    if (/^issue list --repo \S+ --label pbi-discoveries /u.test(joined)) {
      return ok(labelled.map((number) => ({ number })));
    }
    if (/^issue list --repo \S+ --label pbi-housekeeping --state open /u.test(joined)) {
      return ok((housekeeping[args[3]] ?? []).map((number) => ({ number })));
    }
    if (/^issue list --repo \S+ --author/u.test(joined)) {
      return ok(earlier);
    }
    if (joined.startsWith("label create pbi-housekeeping")) {
      return ok("");
    }
    if (joined.startsWith("api --paginate --slurp")) {
      const issue = Number(/issues\/(\d+)\/comments/u.exec(joined)[1]);
      return ok([(comments[issue] ?? []).map(({ id }) => byId.get(id) ?? { id })]);
    }
    if (joined.startsWith("issue view")) {
      return ok({ state: states[args[2]] ?? "OPEN" });
    }
    if (joined.startsWith("issue create")) {
      return ok(`https://github.com/${args[3]}/issues/40\n`);
    }
    if (joined.startsWith("api -X PATCH")) {
      const id = Number(/comments\/(\d+)/u.exec(joined)[1]);
      byId.set(id, { ...byId.get(id), body: JSON.parse(readFileSync(args.at(-1), "utf8")).body });
      return ok({ id });
    }
    if (joined.startsWith("api -X POST")) {
      if (args.at(-2) === "--input") {
        posted.push({ endpoint: args[3], body: JSON.parse(readFileSync(args.at(-1), "utf8")).body });
      }
      return ok({ id: 1 });
    }
    if (/^api repos\/[\w.-]+\/[\w.-]+\/issues\/comments\/\d+$/u.test(joined)) {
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
  return { run, calls, posted, count, comment: (id) => byId.get(id) };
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
const blank = { kind: "", repository: "", title: "", idea: "", context: "", questions: [], issue: 0, comment: "" };
const FILE = {
  ...blank,
  key: "retry-flag-comment",
  refs: ["12/100/0", "12/100/1"],
  outcome: "file",
  reason: "real at main and not tracked",
  kind: "housekeeping",
  repository: "o/r",
  title: "Housekeeping: sync comments",
  idea: "The sync comments match the flags cli.ts parses.",
  context: "src/a.ts:1 names --retries.\n## Not a section",
  questions: ["(Low) Rename or remove the flag?"],
};
const TRACK = {
  ...blank,
  key: "known-sync-gap",
  refs: ["15/200/0"],
  outcome: "track",
  reason: "#20 covers it",
  kind: "player",
  repository: "o/r",
  issue: 20,
  comment: "Also at src/a.ts:1",
};
const DROP = { ...blank, key: "fixed-at-base", refs: ["15/200/0"], outcome: "drop", reason: "fixed at main" };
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

// On 2026-12-01 to 2026-12-04 discovery filed every small write-off finding
// as an issue of its own, and some were defects of dod-guard or the Archon
// pack filed on the game's board.
test("a kept record names its kind and one of three repositories, and a run files one housekeeping issue in each", () => {
  assert.deepEqual(check([{ ...FILE, kind: "" }, TRACK]), ["retry-flag-comment: kind must be one of player, housekeeping"]);
  assert.deepEqual(check([FILE, { ...TRACK, repository: "o/other" }]), [
    'known-sync-gap: repository must be one of o/r, TychoHenzen/dod-guard, TychoHenzen/archon-home, not "o/other"',
  ]);
  assert.deepEqual(check([FILE, { ...TRACK, repository: "tychohenzen/DOD-GUARD" }]), []);
  assert.deepEqual(check([FILE, DROP]), [], "a drop needs neither");
  const split = [{ ...FILE, refs: ["12/100/0"] }, { ...FILE, key: "second-cleanup", refs: ["12/100/1"] }, TRACK];
  assert.deepEqual(check(split), [
    "retry-flag-comment, second-cleanup each file a housekeeping issue in o/r; file one there that names every item",
  ]);
  const apart = [{ ...FILE, refs: ["12/100/0"] }, { ...FILE, key: "pack-cleanup", refs: ["12/100/1"], repository: "TychoHenzen/archon-home" }];
  assert.deepEqual(check([...apart, TRACK]), [], "one housekeeping issue in each repository");
  const players = [{ ...FILE, kind: "player", refs: ["12/100/0"] }, { ...FILE, kind: "player", key: "second-defect", refs: ["12/100/1"] }];
  assert.deepEqual(check([...players, TRACK]), [], "a defect a player notices gets its own issue");
});

test("collect finds a repository's open combined housekeeping issues, oldest first", () => {
  assert.deepEqual(openHousekeeping(fakeGitHub({ housekeeping: { "o/r": [61, 52] } }).run, "o/r"), [52, 61]);
  assert.deepEqual(openHousekeeping(fakeGitHub().run, "o/r"), []);
});

test("a filed discovery is laid out for refinement, with its markers and where it came from", () => {
  const { title, body, problem } = issueTextOf(QUEUE)(FILE);
  assert.equal(problem, "");
  assert.equal(title, "Housekeeping: sync comments");
  assert.match(body, /^<!-- pbi-discovery 12\/100\/0 -->\n<!-- pbi-discovery 12\/100\/1 -->\n## Idea\n/u);
  assert.match(body, /\n### Not a section\n/u);
  assert.match(body, /Found by #12 \(pbi-build-queue run run-100\), and checked against main at abc123/u);
  assert.match(body, /This is the combined housekeeping issue: nothing in it changes what a player or user sees\./u);
  assert.match(body, /\n## Open questions\n\n- \(Low\) Rename or remove the flag\?$/u);
  assert.doesNotMatch(issueTextOf(QUEUE)({ ...FILE, kind: "player" }).body, /combined housekeeping/u);
});

function github(given = {}) {
  const comments = {
    12: [recordComment(100, 12, [record("A"), record("B")])],
    15: [recordComment(200, 15, [record("C"), record("E")])],
  };
  return fakeGitHub({ comments, ...given });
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
  assert.equal(gh.count("label create pbi-housekeeping --repo o/r"), 1);
  const create = gh.calls.find((call) => call.slice(1, 3).join(" ") === "issue create");
  assert.equal(create.at(-1), "pbi-housekeeping", "the combined housekeeping issue carries its label");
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

test("while a combined housekeeping issue is open, a run adds its records there and files no second one", (t) => {
  const open = github({ housekeeping: { "o/r": [61, 52] } });
  assert.throws(
    () => applyDecisions(open.run, { repository: "o/r", queue: QUEUE, decisions: [FILE, TRACK], runId: "d1", scratch: scratch(t) }),
    /nothing was written: retry-flag-comment files a housekeeping issue while #52 is open as the combined one: track its records there/u,
  );
  assert.equal(open.calls.filter((call) => /create|PATCH|POST|edit/u.test(call.join(" "))).length, 0);
  const item = "- The sync comments name --retries, which cli.ts no longer parses (src/a.ts:1).";
  const added = { ...FILE, outcome: "track", title: "", idea: "", context: "", questions: [], issue: 52, comment: item };
  const written = applyDecisions(open.run, { repository: "o/r", queue: QUEUE, decisions: [added, TRACK], runId: "d1", scratch: scratch(t) });
  assert.deepEqual(written.tracked, [
    { key: "retry-flag-comment", issue: 52 },
    { key: "known-sync-gap", issue: 20 },
  ]);
  assert.equal(open.count("issue create"), 0);
  const [comment] = open.posted.filter(({ endpoint }) => endpoint === "repos/o/r/issues/52/comments");
  assert.match(comment.body, /^<!-- pbi-discovery 12\/100\/0 -->\n<!-- pbi-discovery 12\/100\/1 -->\n- The sync comments name --retries/u);
  assert.match(comment.body, /Found by #12 \(pbi-build-queue run run-100\); added by pbi-discovery-queue run `d1`\.$/u);
});

test("a defect of the workflow itself goes to the tool's own repository, which names the product's root in full", (t) => {
  const gh = github();
  const tool = { ...FILE, kind: "player", repository: "TychoHenzen/archon-home", title: "The build queue starts a root past a parked one" };
  const known = { ...TRACK, repository: "TychoHenzen/dod-guard" };
  const written = applyDecisions(gh.run, { repository: "o/r", queue: QUEUE, decisions: [tool, known], runId: "d1", scratch: scratch(t) });
  assert.deepEqual(written, {
    filed: [{ key: "retry-flag-comment", issue: 40, repository: "TychoHenzen/archon-home" }],
    tracked: [{ key: "known-sync-gap", issue: 20, repository: "TychoHenzen/dod-guard" }],
    dropped: [],
  });
  const create = gh.calls.find((call) => call.slice(1, 3).join(" ") === "issue create");
  assert.deepEqual([create[4], create.includes("--label")], ["TychoHenzen/archon-home", false]);
  assert.match(readFileSync(create[create.indexOf("--body-file") + 1], "utf8"), /Found by o\/r#12 \(pbi-build-queue run run-100\), and checked against o\/r's main at abc123/u);
  assert.equal(gh.count("issue list --repo TychoHenzen/archon-home --author @me"), 1);
  assert.equal(gh.count("issue list --repo o/r --author @me"), 0);
  assert.ok(gh.calls.some((call) => call[0] === process.execPath && call.includes("--repository=TychoHenzen/archon-home")));
  assert.equal(gh.count("issue view 20 --repo TychoHenzen/dod-guard"), 1);
  const [comment] = gh.posted.filter(({ endpoint }) => endpoint === "repos/TychoHenzen/dod-guard/issues/20/comments");
  assert.match(comment.body, /Found by o\/r#15 \(pbi-merge-queue run run-200\)/u);
  const decision = discoveriesOf(gh.comment(100)).data.records[0].decision;
  assert.deepEqual(decision, { outcome: "file", issue: 40, repository: "TychoHenzen/archon-home", reason: "real at main and not tracked", run: "d1", sha: "abc123" });
  assert.match(gh.comment(100).body, /Decision: filed as TychoHenzen\/archon-home#40/u);
  assert.match(gh.comment(200).body, /Decision: tracked on TychoHenzen\/dod-guard#20/u);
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

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { moveIssue, moveTarget, movedBody, movedNote, movedTo, takesIssues } from "./move.mjs";

const ok = (stdout) => ({ status: 0, stdout: typeof stdout === "string" ? stdout : JSON.stringify(stdout), stderr: "" });
const failed = (stderr) => ({ status: 1, stdout: "", stderr });

const SOURCE = { title: "Scanner misses a nested fence", body: "## Idea\n\nThe scanner skips it.", state: "open", html_url: "https://github.com/o/r/issues/5" };
const PROJECT = { number: 2, ownerLogin: "o", basePath: "users/o" };
const ITEM = {
  data: {
    repository: {
      issue: {
        fullDatabaseId: 100,
        url: "https://github.com/o/x/issues/1",
        projectItems: { nodes: [{ fullDatabaseId: 77, project: { number: 2, owner: { login: "o" } }, fieldValueByName: { name: "Todo" } }], pageInfo: { hasNextPage: false } },
      },
    },
  },
};
const FIELDS = [{ name: "Status", node_id: "F1", options: [{ id: "b1", name: "Backlog" }, { id: "d1", name: "Done" }] }];

// GitHub as the move sees it. `project` false makes every linked-Project read
// fail, which a move survives with a problem.
function fakeGitHub({ source = SOURCE, comments = [], project = true, close = ok("{}") } = {}) {
  const calls = [];
  const filed = [];
  const run = (command, args) => {
    calls.push(args);
    const joined = args.join(" ");
    if (command === process.execPath) {
      if (args[0].endsWith("linked-project.mjs")) {
        return project ? ok({ project: PROJECT }) : failed("no linked Project");
      }
      return ok("");
    }
    if (joined === "api repos/o/r/issues/5") {
      return ok(source);
    }
    if (joined.startsWith("api --paginate --slurp repos/o/r/issues/5/comments")) {
      return ok([comments]);
    }
    if (joined.startsWith("issue create --repo o/tool")) {
      filed.push({ title: args[args.indexOf("--title") + 1], body: readFileSync(args[args.indexOf("--body-file") + 1], "utf8") });
      return ok("https://github.com/o/tool/issues/12\n");
    }
    if (joined.startsWith("api --method POST repos/o/r/issues/5/comments")) {
      return ok({ id: 901 });
    }
    if (joined.startsWith("api --method PATCH repos/o/r/issues/5")) {
      return close;
    }
    if (joined.startsWith("api graphql")) {
      return ok(ITEM);
    }
    if (joined.startsWith("api users/o/projectsV2/2/fields")) {
      return ok(FIELDS);
    }
    throw new Error(`unexpected call: ${command} ${joined}`);
  };
  return { run, calls, filed };
}

const move = (t, gh) => moveIssue(gh.run, { repository: "o/r", issue: 5, to: "o/tool", reason: "Every change is in the scanner.", scratch: scratch(t, "pbi-move-") });

test("moveTarget takes another repository under the same owner, and nothing else", () => {
  assert.deepEqual(moveTarget("o/r", " o/tool "), { to: "o/tool" });
  assert.deepEqual(moveTarget("O/r", "o/tool.js"), { to: "o/tool.js" });
  assert.match(moveTarget("o/r", "the scanner").problem, /named no repository \("the scanner"\)/u);
  assert.match(moveTarget("o/r", "").problem, /named no repository/u);
  assert.match(moveTarget("o/r", "O/R").problem, /to O\/R, the repository it is already in/u);
  assert.match(moveTarget("o/r", "someone/tool").problem, /someone\/tool, which o does not own/u);
});

test("takesIssues is false for a repository with issues off or archived", () => {
  const repo = (reply) => () => ok(reply);
  assert.equal(takesIssues(repo({ has_issues: true, archived: false }), "o/tool"), true);
  assert.equal(takesIssues(repo({ has_issues: false, archived: false }), "o/tool"), false);
  assert.equal(takesIssues(repo({ has_issues: true, archived: true }), "o/tool"), false);
  assert.throws(() => takesIssues(() => failed("HTTP 404"), "o/tool"), /reading o\/tool failed: HTTP 404/u);
});

test("the moved issue says where it came from and why, then carries the original", () => {
  const body = movedBody({ repository: "o/r", issue: 5, url: SOURCE.html_url, body: SOURCE.body, reason: "Every change\nis in the scanner." });
  assert.equal(
    body,
    "Source: o/r#5 (https://github.com/o/r/issues/5)\n\nMoved here by the o/r workflow: Every change is in the scanner.\n\n---\n\n## Idea\n\nThe scanner skips it.",
  );
  assert.doesNotMatch(movedBody({ repository: "o/r", issue: 5, url: "u", body: " ", reason: "r" }), /---/u);
  const huge = movedBody({ repository: "o/r", issue: 5, url: "u", body: "x".repeat(70_000), reason: "r" });
  assert.equal(huge.length, 65_536);
  assert.match(huge, /cut here: it was over GitHub's size limit\.\)$/u);
});

test("the note on the root names the new issue, and its marker reads back", () => {
  const long = movedNote({ to: "o/tool", number: 12, reason: `Every change ${"x".repeat(2000)}` });
  assert.equal(/\n\nWhy: (.*)\n\n/u.exec(long)[1].length, 500);
  const note = movedNote({ to: "o/tool", number: 12, reason: "Every change is in the scanner." });
  assert.match(note, /^## Moved to o\/tool#12\n\n/u);
  assert.match(note, /\n\nWhy: Every change is in the scanner\.\n\n<!-- pbi-moved to=o\/tool#12 -->$/u);
  assert.deepEqual(movedTo(["hello", note, null]), { to: "o/tool", number: 12 });
  assert.deepEqual(movedTo([movedNote({ to: "o/a", number: 1, reason: "r" }), note]), { to: "o/tool", number: 12 });
  assert.equal(movedTo(["no marker"]), null);
});

test("a move files the issue, notes it, closes the root as not planned, and sets both Statuses", (t) => {
  const gh = fakeGitHub();
  assert.deepEqual(move(t, gh), { filed: "o/tool#12", problems: [] });
  assert.equal(gh.filed.length, 1);
  assert.equal(gh.filed[0].title, SOURCE.title);
  assert.match(gh.filed[0].body, /^Source: o\/r#5 /u);
  const note = gh.calls.find((args) => args.includes("POST")).at(-1);
  assert.match(note, /^body=## Moved to o\/tool#12/u);
  const close = gh.calls.find((args) => args.includes("PATCH"));
  assert.deepEqual(close.slice(-4), ["-f", "state=closed", "-f", "state_reason=not_planned"]);
  const statuses = gh.calls.filter((args) => args[0].endsWith("project-status.mjs")).map((args) => args[5]);
  assert.deepEqual(statuses, ["Backlog", "Done"]);
});

test("a move that stopped halfway finishes without filing a second issue", (t) => {
  const gh = fakeGitHub({ comments: [{ body: movedNote({ to: "o/tool", number: 9, reason: "r" }) }] });
  assert.deepEqual(move(t, gh), { filed: "o/tool#9", problems: [] });
  assert.equal(gh.filed.length, 0);
  assert.equal(gh.calls.filter((args) => args.includes("POST")).length, 0);
  assert.equal(gh.calls.filter((args) => args.includes("PATCH")).length, 1);
});

test("a root that is already closed is not closed again", (t) => {
  const gh = fakeGitHub({ source: { ...SOURCE, state: "closed" }, comments: [{ body: movedNote({ to: "o/tool", number: 9, reason: "r" }) }] });
  assert.equal(move(t, gh).filed, "o/tool#9");
  assert.equal(gh.calls.filter((args) => args.includes("PATCH")).length, 0);
});

test("a Project that cannot be written leaves the move standing, with the problems named", (t) => {
  const gh = fakeGitHub({ project: false });
  const out = move(t, gh);
  assert.equal(out.filed, "o/tool#12");
  assert.deepEqual(
    out.problems.map((problem) => problem.split(":")[0]),
    ["o/tool#12 was not set to Backlog on its Project", "o/r#5 was not set to Done on its Project"],
  );
  assert.equal(gh.calls.filter((args) => args.includes("PATCH")).length, 1);
});

test("a root that cannot be closed fails the move after the new issue is noted, so a retry reuses it", (t) => {
  const gh = fakeGitHub({ close: failed("HTTP 403") });
  assert.throws(() => move(t, gh), /closing #5 failed: HTTP 403/u);
  assert.equal(gh.filed.length, 1);
  assert.equal(gh.calls.filter((args) => args.includes("POST")).length, 1);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { deliveryBranch, handoffGh, handoffVerdict, readHandoff } from "./handoff.mjs";

const TIP = "8b715e48061e787a998b8e683e3b24a502b0e0af";
const OLD = "f13e725f989afddb9501e021eb696bee629c605a";

const handoffBody = (head) =>
  `## Implementation handoff\n\n## Acceptance matrix\n\n\`\`\`json\n${JSON.stringify([{ id: "M1", headSha: head }])}\n\`\`\`\n`;
const comment = (id, body, login = "owner", at = "2026-11-25T00:59:05Z") => ({
  id,
  body,
  created_at: at,
  user: { login },
  author_association: "OWNER",
});
const verified = () => ({ outcome: "verified", remainder: [] });
const remainder = (...lines) => () => ({ outcome: "actionable remainder", remainder: lines });
const input = (comments, extra = {}) => ({ body: "issue body", comments, login: "owner", tip: TIP, ...extra });

test("a handoff that names the tip and passes the proof is not stale", () => {
  assert.deepEqual(handoffVerdict(input([comment(1, handoffBody(TIP))]), verified), { stale: false });
});

test("a handoff that names the tip but fails the proof against the issue is stale", () => {
  const verdict = handoffVerdict(input([comment(7, handoffBody(TIP))]), remainder("acceptance matrix: M9 has non-passing status unverified"));
  assert.deepEqual(verdict, { stale: true, handoff: 7, tip: TIP, remainder: ["acceptance matrix: M9 has non-passing status unverified"] });
});

test("the proof reads the newest handoff by the authenticated login at the branch tip", () => {
  const seen = [];
  const proof = (request) => {
    seen.push(request);
    return verified();
  };
  const comments = [
    comment(1, handoffBody(TIP), "owner", "2026-11-24T00:00:00Z"),
    comment(2, `${handoffBody(TIP)}\nnewest`, "owner", "2026-11-25T00:00:00Z"),
    comment(3, handoffBody(TIP), "someone-else", "2026-11-26T00:00:00Z"),
  ];
  handoffVerdict(input(comments), proof);
  assert.equal(seen.length, 1);
  assert.match(seen[0].handoff, /newest/u);
  assert.equal(seen[0].headSha, TIP);
  assert.equal(seen[0].body, "issue body");
});

test("the route leaves the handoff alone when it is not the draft stage's to refuse", () => {
  const refuse = () => assert.fail("the proof must not run");
  assert.equal(handoffVerdict(input([comment(1, handoffBody(TIP))], { tip: "" }), refuse), null, "no branch");
  assert.equal(handoffVerdict(input([]), refuse), null, "no handoff");
  assert.equal(handoffVerdict(input([comment(1, handoffBody(TIP), "someone-else")]), refuse), null, "not the login's");
  assert.equal(handoffVerdict(input([comment(1, handoffBody(OLD))]), refuse), null, "names another head");
  assert.equal(handoffVerdict(input([comment(1, handoffBody(TIP))], { children: 2 }), refuse), null, "a parent root");
});

test("a proof that cannot read the body or the handoff gives no verdict", () => {
  const unreadable = () => ({ outcome: "parse error", remainder: ["handoff has no ## Acceptance matrix section"] });
  assert.equal(handoffVerdict(input([comment(1, handoffBody(TIP))]), unreadable), null);
});

test("the real post-push proof is the default, and a body it cannot parse gives no verdict", () => {
  assert.equal(handoffVerdict(input([comment(1, handoffBody(TIP))], { body: "no records at all" })), null);
});

test("deliveryBranch finds the codex branch of the issue and nothing else", () => {
  const branches = [{ name: "codex/49-other" }, { name: "codex/492-ide0005", openPullRequest: false }];
  assert.deepEqual(deliveryBranch(branches, 492), { name: "codex/492-ide0005", openPullRequest: false });
  assert.equal(deliveryBranch(branches, 4), null);
  assert.equal(deliveryBranch(undefined, 492), null);
});

const pages = (comments) => JSON.stringify([comments]);

function fakeGh(replies) {
  const calls = [];
  const run = (args) => {
    calls.push(args.join(" "));
    const key = Object.keys(replies).find((part) => args.join(" ").includes(part));
    if (key === undefined) {
      throw new Error(`unexpected gh ${args.join(" ")}`);
    }
    const reply = replies[key];
    if (reply instanceof Error) {
      throw reply;
    }
    return reply;
  };
  return { run, calls };
}

test("readHandoff reads the tip, login, body and comments and returns the verdict", () => {
  const gh = fakeGh({
    "branches/codex/492-x": `${TIP}\n`,
    "api user": "owner\n",
    "issues/492 --jq": JSON.stringify({ body: "issue body", children: 0 }),
    "issues/492/comments": pages([comment(5, handoffBody(TIP))]),
  });
  const branches = [{ name: "codex/492-x", openPullRequest: false }];
  const read = readHandoff({ repository: "o/r", issue: 492, branches }, gh.run, remainder("M9 unverified"));
  assert.deepEqual(read, { verdict: { stale: true, handoff: 5, tip: TIP, remainder: ["M9 unverified"] }, problem: "" });
  assert.equal(gh.calls.length, 4);
});

test("readHandoff reads nothing for a root with no branch or with an open pull request", () => {
  const gh = fakeGh({});
  assert.deepEqual(readHandoff({ repository: "o/r", issue: 492, branches: [] }, gh.run), { verdict: null, problem: "" });
  const open = [{ name: "codex/492-x", openPullRequest: true }];
  assert.deepEqual(readHandoff({ repository: "o/r", issue: 492, branches: open }, gh.run), { verdict: null, problem: "" });
  assert.equal(gh.calls.length, 0);
});

test("readHandoff turns a failed read into no verdict and a problem for the log", () => {
  const gh = fakeGh({ "branches/codex/492-x": new Error("HTTP 502") });
  const read = readHandoff({ repository: "o/r", issue: 492, branches: [{ name: "codex/492-x" }] }, gh.run);
  assert.equal(read.verdict, null);
  assert.match(read.problem, /could not read #492: HTTP 502/u);
});

test("readHandoff asks gh again after a read that failed with an unexpected EOF", () => {
  const answers = fakeGh({
    "branches/codex/492-x": `${TIP}\n`,
    "api user": "owner\n",
    "issues/492 --jq": JSON.stringify({ body: "issue body", children: 0 }),
    "issues/492/comments": pages([comment(5, handoffBody(TIP))]),
  });
  const waits = [];
  let asked = 0;
  const spawn = (command, args) => {
    asked += 1;
    return asked === 1 ? { status: 1, stdout: "", stderr: "unexpected EOF\n" } : { status: 0, stdout: answers.run(args), stderr: "" };
  };
  const gh = handoffGh({ spawn, pauses: [2000, 8000], pause: (milliseconds) => waits.push(milliseconds) });
  const branches = [{ name: "codex/492-x", openPullRequest: false }];

  const read = readHandoff({ repository: "o/r", issue: 492, branches }, gh, remainder("M9 unverified"));
  assert.deepEqual(read, { verdict: { stale: true, handoff: 5, tip: TIP, remainder: ["M9 unverified"] }, problem: "" });
  assert.equal(asked, 5);
  assert.deepEqual(waits, [2000]);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { linkedProject, pbiIssue } from "./backlog.mjs";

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

test("pbiIssue splits the title from the body and keeps the contract under ## Context", () => {
  const issue = pbiIssue(PBI.replaceAll("\n", "\r\n"));
  assert.equal(issue.problem, "");
  assert.equal(issue.title, "Add a dark theme");
  assert.match(issue.body, /^## Idea\n\nThe dashboard/u);
  assert.match(issue.body, /### Request\n\n> add dark mode/u);
});

test("pbiIssue demotes a stray top-level heading into the section above it, outside fences only", () => {
  const issue = pbiIssue(`${PBI}\n## Proposed plan\n\n1. Step\n\n# Notes\n`);
  assert.equal(issue.problem, "");
  assert.match(issue.body, /\n### Proposed plan\n\n1\. Step\n\n### Notes$/u);
  assert.match(issue.body, /```bash\n## not a heading inside a fence\n```/u);
  assert.match(issue.body, /^## Idea\n[\s\S]*\n## Context\n/u);
});

test("pbiIssue names what breaks the issue layout", () => {
  assert.match(pbiIssue("Add a dark theme\n## Idea\n## Context\n").problem, /does not start with a '# <title>' line/u);
  assert.match(pbiIssue("# T\n\n## Idea\n\nx\n").problem, /lacks its ## Idea or ## Context/u);
  assert.match(pbiIssue(`# ${"t".repeat(257)}\n## Idea\n## Context\n`).problem, /over GitHub's 256/u);
  assert.match(pbiIssue(`${PBI}${"x".repeat(65_536)}`).problem, /over GitHub's 65536/u);
  assert.equal(pbiIssue(`${PBI}\n## Open questions\n\n- (Low) colors\n`).problem, "");
});

const PAUSES = [2000, 8000];
const PROJECT = { ownerLogin: "TychoHenzen", number: 7, title: "Board" };
const LINKED = { status: 0, stdout: `${JSON.stringify({ outcome: "resolved", project: PROJECT })}\n`, stderr: "" };
const failedWith = (said) => ({ status: 2, stdout: "", stderr: `linked-project failed: graphql repository.projectsV2: gh failed: ${said}\n` });

// linked-project.mjs as a runner that gives the replies in order, and a pause that records each wait.
function lookup(...replies) {
  const calls = [];
  const waits = [];
  const run = (...call) => {
    calls.push(call);
    return replies[calls.length - 1];
  };
  const find = () => linkedProject(run, "TychoHenzen/CardCleaner", { pauses: PAUSES, pause: (ms) => waits.push(ms) });
  return { calls, waits, find };
}

test("a Project lookup that GitHub's server fails with 502 on every try says so, not that the link is missing", () => {
  const busy = failedWith("gh: Server Error (HTTP 502)");
  const { calls, waits, find } = lookup(busy, busy, busy);

  assert.throws(find, (error) => {
    assert.match(error.message, /^GitHub's server failed with HTTP 502 while the run looked up TychoHenzen\/CardCleaner's linked GitHub Project/u);
    assert.match(error.message, /\(linked-project failed: .*Server Error \(HTTP 502\)\)/u);
    assert.doesNotMatch(error.message, /has no single linked GitHub Project/u);
    return true;
  });
  assert.equal(calls.length, PAUSES.length + 1);
  assert.deepEqual(waits, PAUSES);
});

test("a Project lookup that a 503 failed once goes on with the Project the retry read", () => {
  const { calls, find } = lookup(failedWith("gh: HTTP 503: Service Unavailable"), LINKED);

  assert.deepEqual(find(), PROJECT);
  assert.equal(calls.length, 2);
});

test("a Project lookup GitHub refused with 401, 403 or 404 stops at once with the Project link advice", () => {
  const refusals = [
    failedWith("gh: HTTP 401: Bad credentials"),
    failedWith("gh: HTTP 403: Resource not accessible by personal access token"),
    failedWith("gh: HTTP 404: Not Found"),
    { status: 1, stdout: '{"outcome":"none","repository":"TychoHenzen/CardCleaner","projects":[]}\n', stderr: "" },
  ];
  for (const refused of refusals) {
    const { calls, waits, find } = lookup(refused, LINKED);

    assert.throws(find, /^Error: TychoHenzen\/CardCleaner has no single linked GitHub Project: /u);
    assert.equal(calls.length, 1);
    assert.deepEqual(waits, []);
  }
});

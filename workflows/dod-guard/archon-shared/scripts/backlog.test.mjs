import assert from "node:assert/strict";
import { test } from "node:test";
import { pbiIssue } from "./backlog.mjs";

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

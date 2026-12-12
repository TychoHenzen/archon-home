// Whether a comment is a record a workflow left, not a person's reply.
//
// Every comment on these repositories is posted with the owner's token, so
// the author cannot tell the two apart. Most records carry an HTML comment
// marker. Two do not, and are told apart by the heading that opens them:
//   - the `## Step plan: <task-id>` comment that dod-guard's
//     refine-backlog-item writes (the heading archon-pbi's tasks.mjs reads),
//   - refinement's `## Refinement decisions` comment (archon-pbi-step's
//     refine.md).
// ASSUMPTION: a person's reply never opens with one of those headings, and
// every other record a workflow leaves carries a marker.

const MARKER = /<!--\s*[\w-]+/u;
const HEADED = /^\s*##[ \t]+(?:Step plan:|Refinement decisions)/u;

export function isWorkflowRecord(body) {
  const text = body ?? "";
  return MARKER.test(text) || HEADED.test(text);
}

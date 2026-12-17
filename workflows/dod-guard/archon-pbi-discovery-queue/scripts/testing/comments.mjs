// The comments the discovery queue reads on issues: a run's records, the
// comment refinement posts on an issue it splits, and the comment this queue
// posts on an open combined issue for the records it adds there.
import { recordOf, renderComment } from "../../../archon-pbi/scripts/discoveries.mjs";

export const record = (title) => {
  const found = { title, where: ["src/a.ts:1"], evidence: "e", effect: "none visible" };
  return recordOf("x.json", JSON.stringify(found));
};
export const recordComment = (id, issue, records, association = "OWNER") => ({
  id,
  author_association: association,
  body: renderComment({ run: `run-${id}`, queue: "build", issue, left: 0, records }),
});
export const decided = { outcome: "drop", issue: null, reason: "fixed", run: "old", sha: "s" };

const SPLIT = "## Split into separate issues\n\n<!-- pbi-split -->\n\n- #139\n- #140\n";
export const splitComment = (id) => ({ id, author_association: "OWNER", body: SPLIT });
export const trackedComment = (id, refs, item) => ({
  id,
  author_association: "OWNER",
  body: [
    ...refs.map((ref) => `<!-- pbi-discovery ${ref} -->`),
    item,
    "",
    "Found by #9 (pbi-build-queue run run-9); added by pbi-discovery-queue run `d0`.",
  ].join("\n"),
});
// A body that names the issues it replaces, as refine-spec writes it.
export const supersedes = (numbers) =>
  `Idea.\n\n## Implementation notes\n\n### supersedes\n\n\`\`\`json\n${JSON.stringify(numbers)}\n\`\`\`\n`;

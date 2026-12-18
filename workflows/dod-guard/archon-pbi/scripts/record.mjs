// The saved record of one issue as GitHub reads it now (details.mjs), for patch.mjs.
import { PAGE } from "./details.mjs";
import { EPIC_LABEL } from "./epic.mjs";

const lower = (value) => String(value ?? "").toLowerCase();
export const sameRepository = (left, right) => lower(left) === lower(right);
const reference = ({ repository, number }) => ({ repository: repository.nameWithOwner, number });
const cut = (list) => list.totalCount > list.nodes.length;
const comment = ({ databaseId, body, authorAssociation }) => {
  return { id: databaseId, body, author_association: authorAssociation };
};
const blocker = (found) => ({ ...reference(found), state: lower(found.state) });

// The saved issue `record` as GitHub reads it now (`read`), or why it cannot say.
export function recordOf(record, read) {
  if (lower(read.state) !== lower(record.state)) {
    return { whole: `#${record.number} was closed or reopened` };
  }
  if ([read.comments, read.subIssues, read.blockedBy].some(cut)) {
    return { whole: `#${record.number} has more than ${PAGE} comments, sub-issues or blockers` };
  }
  return {
    record: {
      ...record,
      title: read.title,
      body: read.body === "" ? null : read.body,
      parent: read.parent ? reference(read.parent) : null,
      children: read.subIssues.nodes.map(reference),
      blockedBy: read.blockedBy.nodes.map(blocker),
      comments: read.comments.nodes.map(comment),
    },
  };
}

// Whether the issue is an open epic, which the snapshot lists by number.
export const isEpic = (read) =>
  lower(read.state) === "open" && read.labels.nodes.some(({ name }) => name === EPIC_LABEL);

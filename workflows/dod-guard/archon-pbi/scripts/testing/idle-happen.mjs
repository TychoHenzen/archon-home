// What happens on GitHub between two fires of the idle-fire tests (idle-github.mjs). A comment updates its
// issue and so the repository's newest update; a Status move updates only the Project; a push only the
// repository. A link or a comment edited in place updates nothing the change query's fingerprint reads,
// which is why only the watch (unchanged.mjs) can see it.
const stamp = (state) => {
  state.clock += 1;
  return new Date(Date.UTC(2026, 11, 10, 10, state.clock)).toISOString();
};

const change = (hub, number, make) => {
  hub.state.issues = hub.state.issues.map((row) => (row.number === number ? make(row) : row));
};

const withIssue = (row, over) => ({ ...row, issue: { ...row.issue, ...over } });

export const happen = {
  comment(hub, number, body) {
    const at = stamp(hub.state);
    const comment = { id: hub.state.clock + 100, author_association: "OWNER", body };
    const comments = (row) => [...(row.issue?.comments ?? []), comment];
    change(hub, number, (row) => ({ ...withIssue(row, { comments: comments(row) }), touched: at }));
    hub.state.changed = at;
  },
  rewrite(hub, number, { id, body }) {
    const edit = (comment) => (comment.id === id ? { ...comment, body } : comment);
    change(hub, number, (row) => withIssue(row, { comments: row.issue.comments.map(edit) }));
  },
  move(hub, number, status) {
    change(hub, number, (row) => ({ ...row, status }));
    hub.state.moved = stamp(hub.state);
  },
  push(hub) {
    hub.state.pushed = stamp(hub.state);
  },
  block(hub, number, blocker) {
    const blocked = (row) => [...(row.issue?.blockedBy ?? []), { repository: "o/r", ...blocker }];
    change(hub, number, (row) => withIssue(row, { blockedBy: blocked(row) }));
  },
  unblock(hub, number) {
    change(hub, number, (row) => withIssue(row, { blockedBy: [] }));
  },
  adopt(hub, number, parent) {
    change(hub, number, (row) => ({ ...row, parent }));
  },
};

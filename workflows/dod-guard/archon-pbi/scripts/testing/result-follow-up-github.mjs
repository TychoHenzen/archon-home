// GitHub as result-follow-up-move.mjs sees it, for issue #89 of o/r and its
// pull request #108. The fake keeps what the script writes (the bodies, the
// comments, the issues filed and the Project Statuses set), so a test reads
// the state after the move, not the calls that made it.
import { ISSUE_BODY, PULL_BODY } from "./result-follow-up-bodies.mjs";
import { ROUTES } from "./result-follow-up-routes.mjs";

// `project: false` makes every linked-Project read fail, and `failing` names
// writes that fail ("create" for the follow-up's filing, "note" for the note on
// the issue). `comments` are the issue's earlier comments, bodies only, and
// `others` the issues and pull requests (with `pull_request`) that the
// repository's list shows besides the follow-ups filed.
export function fakeGitHub(settings = {}) {
  const { issueBody = ISSUE_BODY, pullBody = PULL_BODY, comments = [], others = [] } = settings;
  const { project = true, failing = [] } = settings;
  const earlier = comments.map((body) => ({ body }));
  const state = { issueBody, pullBody, comments: earlier, filed: [], others, statuses: [], edits: [] };
  const run = (command, args) => {
    const call = { command, args, joined: args.join(" ") };
    const route = ROUTES.find(([matches]) => matches(call));
    if (route === undefined) {
      throw new Error(`unexpected call: ${command} ${call.joined}`);
    }
    return route[1](state, call, { project, failing });
  };
  return { run, state };
}

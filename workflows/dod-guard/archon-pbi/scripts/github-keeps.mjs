// Proves the `Keeps:` lines of an issue that only GitHub's own state can show
// (#181). The submit step ticks a `Keeps:` line only on a passing test, and
// no test shows that a comment is still on the issue, so dod-guard's merge
// check used to refuse the pull request over such a line. `prove` reads the
// issue's own `Keeps:` lines and its comments from GitHub, and says for each
// line whether the read proves it (`read-back`, with the sentence that names
// what was read) or whether only a passing test can (`test`).
//
// Every GitHub call goes through `run(command, args)`, which returns
// { status, stdout, stderr }, so the tests drive it offline.
import { ghJson } from "../../archon-shared/scripts/backlog.mjs";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { headingOf, readBack } from "./comment-keeps.mjs";
import { listComments, runProcess } from "./discoveries.mjs";
import { git } from "./refs.mjs";

const { acceptanceCriteria } = await importDodGuard("lib", "acceptance-criteria.mjs");

// `head` is the commit that the draft pull request is built from. A line read
// as about a comment is never proved by anything but the read, and any other
// line is left to its test.
export function proveKeeps(run, { repository, issue, head }) {
  const view = ["issue", "view", String(issue), "--repo", repository, "--json", "body"];
  const { body } = ghJson(run, view, `reading #${issue}`);
  const texts = acceptanceCriteria(body).map(({ text }) => text);
  const keeps = texts.filter((text) => text.startsWith("Keeps:"));
  const about = keeps.filter((line) => headingOf(line) !== "");
  const comments = about.length > 0 ? listComments(run, repository, issue) : [];
  const lines = keeps.map((line) =>
    about.includes(line) ? { line, how: "read-back", ...readBack({ comments, line, head }) } : { line, how: "test" },
  );
  return { issue, head, lines };
}

function issueOf(value) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    throw new Error(`--issue must be an issue number, not ${value}`);
  }
  return number;
}

runCli({
  url: import.meta.url,
  name: "github-keeps.mjs",
  required: ["repository", "issue", "repo"],
  commands: {
    prove: ({ repository, issue, repo }) => {
      const head = git(repo, ["rev-parse", "HEAD"]);
      return JSON.stringify(proveKeeps(runProcess, { repository, issue: issueOf(issue), head }), null, 2);
    },
  },
});

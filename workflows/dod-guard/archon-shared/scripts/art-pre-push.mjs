// The pre-push hook of a prepared worktree (art-hook.mjs): before git sends
// branches to a remote, the submodule commits they record reach the
// submodule's own remote (submodule-art.mjs). A build session's own
// `git push` then cannot publish a branch whose art only this machine holds
// (#254). A push of the outer repository that this stops exits non-zero, and
// git sends nothing.
//
// Git passes the remote's name as the first argument and one line per ref on
// stdin: `<local ref> <local sha> <remote ref> <remote sha>`.
import { readFileSync } from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { pushSubmoduleArt } from "./submodule-art.mjs";

const NOTHING = /^0+$/u;

// The commits the lines push, a deletion excluded.
export const pushedCommits = (text) =>
  text
    .split(/\r?\n/u)
    .map((line) => line.split(" ")[1])
    .filter((sha) => sha && !NOTHING.test(sha));

export function main(remote, input, repo = process.cwd()) {
  for (const sha of pushedCommits(input)) {
    pushSubmoduleArt(repo, sha, remote);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    main(process.argv[2] || "origin", readFileSync(0, "utf8"));
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}

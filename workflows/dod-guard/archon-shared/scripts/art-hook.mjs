// Makes a prepared worktree's own `git push` carry its submodules' new commits
// along (#254), the way publish.mjs's pushes do (refs.mjs). A build session
// pushes its finished work itself, and git pushes only the outer repository.
//
// A pre-push hook (art-pre-push.mjs) does it. Worktrees of one repository
// share the hooks folder, so the hook acts only in a worktree that holds a
// marker file in its own git folder, which this writes when the workflow
// prepares the worktree. The owner's own checkout and every other worktree
// push as before. The marker also names the script, so a prepared worktree
// that outlives its run's copy of the scripts pushes as it did before until
// the next run prepares it again.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const SCRIPT = fileURLToPath(new URL("art-pre-push.mjs", import.meta.url));
const MARKER = "archon-art-guard";
const SIGNATURE = "# archon-art-guard (#254)";

const HOOK = `#!/bin/sh
${SIGNATURE}
# Acts only in a worktree that holds the marker its run's start wrote.
marker="$(git rev-parse --absolute-git-dir 2>/dev/null)/${MARKER}"
[ -f "$marker" ] || exit 0
. "$marker"
[ -f "$ART_SCRIPT" ] || exit 0
exec "$ART_NODE" "$ART_SCRIPT" "$@"
`;

const quoted = (path) => `'${path.replaceAll("\\", "/").replaceAll("'", "'\\''")}'`;

function ask(repo, args) {
  const result = spawnSync("git", args, { cwd: repo, encoding: "utf8", windowsHide: true });
  return result.status === 0 ? result.stdout.trim() : "";
}

// Returns a sentence for the run's log when the hook could not be set, else "".
// ASSUMPTION: a repository that sets `core.hooksPath` keeps tracked hooks
// there, such as husky's, so writing ours into that folder would dirty the
// checkout. Its pushes stay as they were, and the note says so.
export function installArtGuard(repo) {
  if (!existsSync(join(repo, ".gitmodules"))) {
    return "";
  }
  const gitDir = ask(repo, ["rev-parse", "--absolute-git-dir"]);
  const hooks = ask(repo, ["rev-parse", "--git-path", "hooks"]);
  if (!gitDir || !hooks) {
    return "";
  }
  if (ask(repo, ["config", "--get", "core.hooksPath"])) {
    return "This repository sets core.hooksPath, so a session's own git push is not checked for submodules.";
  }
  const hook = join(resolve(repo, hooks), "pre-push");
  if (existsSync(hook) && !readFileSync(hook, "utf8").includes(SIGNATURE)) {
    return `The pre-push hook ${hook} is not the workflow's, so a session's own push is not checked for submodules.`;
  }
  mkdirSync(resolve(repo, hooks), { recursive: true });
  writeFileSync(hook, HOOK);
  chmodSync(hook, 0o755);
  writeFileSync(join(gitDir, MARKER), `ART_NODE=${quoted(process.execPath)}\nART_SCRIPT=${quoted(SCRIPT)}\n`);
  return "";
}

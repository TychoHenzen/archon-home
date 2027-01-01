// A direct remote-list timeout is a failed safety read, not a failed removal.
// Repeat only the exact known command, once per repository per cleanup run.
const REMOTE_TIMEOUT = /^Command failed: git -C (.+?) ls-remote --quiet -- origin\r?\ntimed out after 10000 ms$/u;

export const isRemoteTimeout = (error) => REMOTE_TIMEOUT.test(error);

function readRemote(git, repo) {
  const args = ["-C", repo, "ls-remote", "--quiet", "--", "origin"];
  try {
    const result = git(undefined, args, { timeout: 10000, attempts: 1 });
    if (result.status === 0) {
      return `git lists the refs of origin in ${repo} now; cleanup eligibility was not checked`;
    }
    const detail = result.stderr.trim() || "it printed nothing";
    return `git ls-remote in ${repo} exited with code ${result.status}: ${detail}`;
  } catch (failure) {
    return failure.message;
  }
}

export function remoteCheckReader(git, fallback) {
  const answers = new Map();
  return (error) => {
    const match = REMOTE_TIMEOUT.exec(error);
    if (!match) return fallback(error);
    const repo = match[1];
    if (!answers.has(repo)) answers.set(repo, readRemote(git, repo));
    return answers.get(repo);
  };
}

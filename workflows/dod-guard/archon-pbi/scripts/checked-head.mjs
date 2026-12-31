import { isEntry } from "../../archon-shared/scripts/cli.mjs";
import { pushChecked, verifyBeforePush } from "./pack-candidate.mjs";
import { git } from "./refs.mjs";

function selectedBranch(repo, issue, mode) {
  if (!/^[1-9]\d*$/u.test(issue) || !["check", "push"].includes(mode)) {
    throw new Error("Usage: node checked-head.mjs check|push <issue-number>");
  }
  const branch = git(repo, ["symbolic-ref", "--short", "HEAD"]);
  if (!branch.startsWith(`codex/${issue}-`)) throw new Error("Checkout is not the selected issue branch");
  if (git(repo, ["status", "--porcelain"])) throw new Error("Commit the final candidate before checking it");
  return branch;
}

export function checkedHead(repo, { issue, mode, repository }, deps = {}) {
  const branch = selectedBranch(repo, issue, mode);
  const head = git(repo, ["rev-parse", "HEAD"]);
  const candidate = { head, target: branch, repository, sourceRef: "HEAD", sourceTip: head };
  const checked = mode === "push" ? pushChecked(repo, candidate, deps)
    : verifyBeforePush(repo, candidate, deps);
  if (checked) console.log(`Packwiz and pinned quality passed for ${head} against ${checked.base}`);
  return head;
}

if (isEntry(import.meta.url)) {
  try {
    console.log(checkedHead(process.cwd(), { mode: process.argv[2],
      issue: process.argv[3], repository: process.argv[4] }));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

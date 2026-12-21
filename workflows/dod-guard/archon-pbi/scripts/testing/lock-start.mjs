// A build's start command run as its node runs it, on a checkout with a
// leftover index.lock (lock-start.test.mjs). gh and the two Project scripts
// are faked (fake-gh.mjs, lock-start-preload.mjs), so nothing reaches GitHub.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { git, scratch } from "../../../archon-shared/scripts/testing.mjs";
import { fakeGh } from "./fake-gh.mjs";
import { leaveLock } from "./lock.mjs";
import { issueBranch } from "./origin.mjs";

const PRELOAD = new URL("./lock-start-preload.mjs", import.meta.url).href;
const BODY = "## Examples\n\n### E1: a\n\nIt works.\n\n## Acceptance criteria\n\n- [ ] it works\n";

// gh's answers for one start of issue 9, which is on the Project already.
function replies(base) {
  const item = { fullDatabaseId: 2, project: { number: 1, owner: { login: "o" } }, fieldValueByName: null };
  const issue = { fullDatabaseId: 1, url: "u", projectItems: { nodes: [item], pageInfo: { hasNextPage: false } } };
  const field = { name: "Status", node_id: "F", options: [{ id: "p", name: "In Progress" }] };
  return [
    // Before "api user", which this call's path also holds.
    ["/fields", JSON.stringify([field])],
    ["issue view 9", JSON.stringify({ title: "Fix a thing", body: BODY, assignees: [] })],
    ["api user", JSON.stringify({ login: "me" })],
    ["repo view", JSON.stringify({ defaultBranchRef: { name: base } })],
    ["projectItems", JSON.stringify({ data: { repository: { issue } } })],
  ];
}

// Runs `<script> start` for issue 9. Returns the checkout, the lock it was
// left with and the command's printed result.
export function buildStart(t, script, { linkedProjectExit = 0 } = {}) {
  const { repo, base } = issueBranch(t, "codex/3-fix-the-queue");
  git(repo, ["switch", "-q", base]);
  const lock = leaveLock(repo);
  const gh = fakeGh(scratch(t, "lock-gh-"), replies(base));
  const options = `${gh.env.NODE_OPTIONS} --import=${PRELOAD}`;
  const env = { ...process.env, ...gh.env, NODE_OPTIONS: options, FAKE_LINKED_PROJECT_EXIT: String(linkedProjectExit) };
  const cli = fileURLToPath(new URL(`../${script}`, import.meta.url));
  const args = ["start", "--repository=TychoHenzen/write-off", "--issue=9", `--repo=${repo}`];
  args.push(`--dir=${scratch(t, "lock-state-")}`);
  const result = spawnSync(process.execPath, [cli, ...args], { cwd: repo, env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return { repo, lock, out: JSON.parse(result.stdout) };
}

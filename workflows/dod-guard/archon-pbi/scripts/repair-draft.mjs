import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

function matchesSelection(pr, expected) {
  return pr?.state === "OPEN" && pr.number === expected.number && Boolean(pr.node_id) &&
    typeof pr.draft === "boolean";
}

function matchesBase(pr, expected) {
  return pr.base?.repo?.full_name === expected.repository &&
    Boolean(pr.base?.repo?.default_branch) && pr.base.ref === pr.base.repo.default_branch;
}

function matchesHead(pr, expected) {
  return pr.head?.repo?.full_name === expected.repository &&
    pr.head.ref === expected.branch && pr.head.sha === expected.sha;
}

function verified(pr, expected) {
  if (!matchesSelection(pr, expected) || !matchesBase(pr, expected) || !matchesHead(pr, expected)) {
    throw new Error("Cannot verify the original open same-repository PR at the pushed repair head");
  }
  return pr;
}

function readPullRequest(repository, number) {
  const pullRequest = JSON.parse(call("gh", ["api", `repos/${repository}/pulls/${number}`]));
  return { ...pullRequest, state: pullRequest.state?.toUpperCase() };
}

function convertToDraft(nodeId) {
  const query = "mutation($id:ID!) { convertPullRequestToDraft(input:" +
    "{pullRequestId:$id}) { pullRequest { id isDraft } } }";
  return call("gh", ["api", "graphql", "-f", `query=${query}`, "-f", `id=${nodeId}`]);
}

export function draftForRepair(expected, read, convert) {
  const before = verified(read(), expected);
  if (before.draft) return;
  let mutationError;
  try { convert(before.node_id); } catch (error) { mutationError = error; }
  const after = verified(read(), expected);
  if (after.node_id !== before.node_id || !after.draft) {
    throw new Error("Conversion to draft not verified; do not run Update mode", { cause: mutationError });
  }
}

function call(command, args) {
  return execFileSync(command, args, { encoding: "utf8", windowsHide: true }).trim();
}

function main([repository, rawNumber, issue]) {
  if (!/^[\w.-]+\/[\w.-]+$/u.test(repository ?? "") ||
      ![rawNumber, issue].every(value => /^[1-9]\d*$/u.test(value ?? ""))) {
    throw new Error("Expected repository, pull request and issue numbers");
  }
  const number = Number(rawNumber);
  const branch = call("git", ["symbolic-ref", "--short", "HEAD"]);
  if (!branch.startsWith(`codex/${issue}-`)) throw new Error("Checkout is not the selected issue branch");
  const sha = call("git", ["rev-parse", "HEAD"]);
  draftForRepair(
    { repository, number, branch, sha },
    () => readPullRequest(repository, number),
    convertToDraft,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}

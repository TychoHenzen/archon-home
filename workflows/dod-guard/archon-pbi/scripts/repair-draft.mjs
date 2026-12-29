import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export function draftForRepair(expected, read, convert) {
  function verified(pr) {
    if (pr?.state !== "OPEN" || pr.number !== expected.number ||
        pr.base?.repo?.full_name !== expected.repository ||
        !pr.base?.repo?.default_branch || pr.base.ref !== pr.base.repo.default_branch ||
        pr.head?.repo?.full_name !== expected.repository ||
        pr.head?.ref !== expected.branch || pr.head?.sha !== expected.sha ||
        !pr.node_id || typeof pr.draft !== "boolean") {
      throw new Error("Cannot verify the original open same-repository PR at the pushed repair head");
    }
    return pr;
  }

  const before = verified(read());
  if (before.draft) return;
  let mutationError;
  try { convert(before.node_id); } catch (error) { mutationError = error; }
  const after = verified(read());
  if (after.node_id !== before.node_id || !after.draft) {
    throw new Error("Conversion to draft not verified; do not run Update mode", { cause: mutationError });
  }
}

function call(command, args) {
  return execFileSync(command, args, { encoding: "utf8", windowsHide: true, timeout: 30_000 }).trim();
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
    () => {
      const pr = JSON.parse(call("gh", ["api", `repos/${repository}/pulls/${number}`]));
      return { ...pr, state: pr.state?.toUpperCase() };
    },
    id => call("gh", ["api", "graphql", "-f", "query=mutation($id:ID!) { convertPullRequestToDraft(input:{pullRequestId:$id}) { pullRequest { id isDraft } } }", "-f", `id=${id}`]),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}

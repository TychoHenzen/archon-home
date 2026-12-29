import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isEntry } from "../../archon-shared/scripts/cli.mjs";
import { commitOf } from "./refs.mjs";
import { conflictCandidateRef } from "./conflict-checkout.mjs";
import { verifyBeforePush } from "./pack-candidate.mjs";

export function guardedTriageRunner(git, { head, target }, receipt) {
  if (!receipt) return git;
  return (args, exitCodes) => {
    if (args[0] === "push") {
      const expected = ["push", "origin", `${head}:refs/heads/${target}`];
      if (args.length !== expected.length || args.some((arg, i) => arg !== expected[i])) {
        throw new Error("Triage tried to push a different target or commit; no push made");
      }
      receipt.confirm();
    }
    return git(args, exitCodes);
  };
}

async function native(root, module) {
  const relative = join("skills", "complete-pr", "scripts", "lib", `conflict-triage-${module}.mjs`);
  return import(pathToFileURL(join(root, relative)).href);
}

const SHA = /^[0-9a-f]{40}$/u;

function selectedState(state, { repository, issue, pull }) {
  return state.repository?.toLowerCase() === repository?.toLowerCase() &&
    String(state.pullNumber) === pull && /^[1-9]\d*$/u.test(issue) &&
    state.branch?.startsWith(`codex/${issue}-`);
}

export function selectionOf(state, inputs) {
  if (!selectedState(state, inputs)) {
    throw new Error("Triage state must match this workflow's repository, pull request and issue branch");
  }
  if (![state.mergeSha, state.trustedHead, state.recordedBase].every(sha => SHA.test(sha ?? ""))) {
    throw new Error("Triage state must record the merge commit and its exact original head and base");
  }
  return {
    repository: inputs.repository, head: state.mergeSha, target: state.branch, trustedHead: state.trustedHead,
    recordedBase: state.recordedBase, sourceRef: "HEAD", sourceTip: state.mergeSha,
  };
}

// Local inspection never proves the archived change is part of the merge.
// Require an explicit, exact reconciliation before invoking any push guard.
export function requireCandidateReconciliation(state, pending) {
  if (!pending) return;
  const evidence = state.localCandidateReconciliation;
  if (evidence?.candidate !== pending || evidence?.merge !== state.mergeSha ||
      !["incorporated", "already-covered"].includes(evidence?.disposition) ||
      typeof evidence?.evidence !== "string" || !evidence.evidence.trim()) {
    throw new Error(`Local conflict candidate ${pending} must be reconciled against this exact merge before push`);
  }
}

async function main([root, repository, pull, issue, stateFile, expectedCandidate = ""]) {
  const repo = process.cwd();
  const { createGitRunner } = await native(root, "git");
  const { outsideRepository } = await native(root, "inputs");
  const { runCommand } = await native(root, "command");
  const git = createGitRunner(repo);
  const statePath = outsideRepository(git, stateFile);
  const state = JSON.parse(readFileSync(statePath, "utf8"));
  const selection = selectionOf(state, { repository, pull, issue });
  const candidateRef = conflictCandidateRef(issue);
  const confirmCandidate = () => {
    if (commitOf(repo, candidateRef) !== expectedCandidate) {
      throw new Error("Local conflict candidate moved since checkout; no push made");
    }
  };
  confirmCandidate();
  requireCandidateReconciliation(state, expectedCandidate);
  const validated = verifyBeforePush(repo, selection);
  if (expectedCandidate && !validated) throw new Error("Cannot publish a local conflict candidate without its guard");
  const receipt = validated && { confirm() { confirmCandidate(); validated.confirm(); } };
  const runner = guardedTriageRunner(git, selection, receipt);
  const result = await runCommand("push", { state: statePath }, { git: runner });
  if (expectedCandidate) {
    // The exact approved merge is now published; the kept ref still preserves the original.
    git(["update-ref", "-d", candidateRef, expectedCandidate]);
  }
  console.log(JSON.stringify(result, null, 2));
}

if (isEntry(import.meta.url)) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(typeof error.toJSON === "function" ? JSON.stringify(error) : error.message);
    process.exitCode = 1;
  }
}

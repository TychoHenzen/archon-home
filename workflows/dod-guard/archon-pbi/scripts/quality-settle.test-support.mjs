import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { git, scratch } from "../../archon-shared/scripts/testing.mjs";
import { CandidateQualityFailure, localQualityRepair } from "./pack-quality-failure.mjs";
import { commitFile, issueBranch } from "./testing/origin.mjs";

export const REPO = "TychoHenzen/odd-assembly";
export const BRANCH = "codex/65-make-layered-5x5x5-fields-and-the-elite-7x7-table-gate";
// Exact scanner stdout/stderr from the failed native settle node; only the
// temporary executable path prefix is omitted.
const GATE_FILE = new URL("./testing/quality-settle/odd-65-gate.txt", import.meta.url);
export const GATE_REFUSAL = readFileSync(GATE_FILE, "utf8").trim();
export function rejected(t) {
  const run = issueBranch(t, BRANCH);
  const base = git(run.repo, ["rev-parse", "HEAD"]);
  const head = commitFile(run.repo, "retained.txt", "Implement #65 locally");
  git(run.repo, ["remote", "set-url", "origin", `https://github.com/${REPO}.git`]);
  const failure = new CandidateQualityFailure(new Error(GATE_REFUSAL), { head, base, branch: BRANCH, remote: base });
  const remote = { remoteHead: () => base, liveHead: () => base };
  const repair = (repo, options) => localQualityRepair(repo, options, remote);
  return { ...run, base, head, failure, remote, repair };
}
const FROZEN = fileURLToPath(new URL("./testing/quality-settle/odd-65-step.json", import.meta.url));
export function frozenStep(t) {
  const dir = scratch(t, "quality-settle-");
  const joined = JSON.parse(readFileSync(FROZEN, "utf8"));
  const step = join(dir, "step.json");
  writeFileSync(step, JSON.stringify(joined));
  return { dir, joined, step, history: join(dir, "history.json") };
}

// Where every open issue of a repository stands, and whether each queue that
// should move it can. The pipeline promises that an open issue is always one
// of four things: worked by a live run, waiting in a queue that will pick it,
// waiting on a question the owner can see, or done. An issue that is none of
// them is stuck, and so is a queue that cannot run. This reads the same
// snapshot, classifier and pick rules the queues use, so it says what they
// would do, and it writes nothing.
//
// This file puts the ledger together from one reading of GitHub and Archon,
// and runs it from the command line. ledger-archon.mjs reads Archon,
// ledger-running.mjs judges a live run, ledger-health.mjs a queue,
// ledger-holds.mjs a held root, and ledger-issues.mjs gives each issue its row.

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { classify, readinessOf, snapshot } from "./queue.mjs";
import { ghPulls } from "./open-pulls.mjs";
import { worktreeBranches } from "./worktrees.mjs";
import { flowOf } from "./spec.mjs";
import { stallOf } from "./ledger-running.mjs";
import { queueState } from "./ledger-health.mjs";
import { offProject, issueStates, unownedPulls } from "./ledger-issues.mjs";
import { bindingsOf, triggerOf, triggerFiles, archonJson, liveOf, receiptOf, runRecord } from "./ledger-archon.mjs";
export { progressOf, stallOf } from "./ledger-running.mjs";
export { queueState, heldCapacity } from "./ledger-health.mjs";
export { waitsOf } from "./ledger-holds.mjs";
export { offProject, issueStates, unownedPulls } from "./ledger-issues.mjs";
export { bindingsOf, triggerOf } from "./ledger-archon.mjs";

export const QUEUES = ["refine", "build", "merge", "discovery", "upkeep"];
const ORDER = { stuck: 0, asking: 1, working: 2, queued: 3 };

export function ledger(inputs) {
  const { repository, now, queues: queueInputs, annotated, classified, readiness, held } = inputs;
  const live = inputs.live.map((run) => ({ ...run, stall: run.progress ? stallOf(run.progress, run.tree ?? null, now, run.started_at) : null }));
  const queues = queueInputs.map((input) => queueState(input, live, now));
  const issues = new Map((annotated.issues ?? []).map((issue) => [issue.number, issue]));
  const roots = issueStates({
    groups: classified.groups,
    pullRequests: annotated.pullRequests ?? [],
    readiness,
    live,
    held,
    issues,
    queues,
    now,
    repository,
  });
  const done = classified.groups.length - roots.length;
  const rows = [...roots, ...offProject(inputs.openIssues, annotated.items, repository)].sort(
    (a, b) => ORDER[a.state] - ORDER[b.state] || a.issue - b.issue,
  );
  const counts = { stuck: 0, asking: 0, working: 0, queued: 0, done };
  for (const row of rows) {
    counts[row.state] += 1;
  }
  return { repository, at: now, queues, issues: rows, pulls: unownedPulls(annotated.unlinkedPullRequests), counts };
}

// archon-home's root: this file sits in workflows/dod-guard/archon-pbi/scripts.
const HOME = fileURLToPath(new URL("../../../../", import.meta.url));

// Reads everything the ledger needs. It takes the snapshot the queues take,
// without the merge queue's closure writes, in a folder of its own.
export function readLedger({ repository, home = HOME, now = new Date().toISOString() }) {
  const bindings = bindingsOf(triggerFiles(home), repository);
  const cwd = bindings.find((binding) => binding.cwd && existsSync(binding.cwd))?.cwd;
  if (!cwd) {
    throw new Error(`no pbi trigger binding for ${repository} names a checkout that exists`);
  }
  const dir = mkdtempSync(join(tmpdir(), "pbi-ledger-"));
  try {
    const annotated = snapshot({ queue: "build", repository, dir, apply: false });
    // The ledger reads the build queue's snapshot, so it classifies the way
    // the build queue does: with its flow, which says whether a spec body is
    // ready for build, and the repository, which decides the spec's build.
    const flow = flowOf(bindings.find((binding) => binding.queue === "build")?.flow);
    const classified = classify(annotated, { flow, repository });
    const readiness = readinessOf(classified, ghPulls(repository));
    const live = liveOf(cwd);
    // 1000 is the most Archon lists. The three repositories' half-hourly
    // queues fill 300 receipts in about 33 hours, so on 2026-12-05 a daily
    // binding whose last fire was a day and a half old read as silent.
    const receipts = archonJson(["trigger", "list", "--limit", "1000"], cwd);
    // Three queues that one dispatch binding starts read its receipt once.
    const received = new Map();
    const receiptFor = (driver) => {
      if (!received.has(driver.name)) {
        received.set(driver.name, receiptOf(driver, receipts, cwd));
      }
      return received.get(driver.name);
    };
    const queues = QUEUES.map((queue) => {
      const { binding, driver } = triggerOf(bindings, queue);
      const receipt = driver ? receiptFor(driver) : null;
      const blockerId = receipt?.blocker?.kind === "run" ? receipt.blocker.id : null;
      const blocker = blockerId && !live.some((run) => run.id === blockerId) ? runRecord(blockerId, cwd) : null;
      return { queue, binding, receipt, blocker };
    });
    const porcelain = execFileSync("git", ["worktree", "list", "--porcelain"], { cwd, encoding: "utf8" });
    // From the main checkout every worktree counts, its own included, so no
    // path is left out.
    const held = worktreeBranches(porcelain, join(dir, "none"));
    const listed = ["issue", "list", "--repo", repository, "--state", "open", "--limit", "1000", "--json", "number,title"];
    const openIssues = JSON.parse(execFileSync("gh", listed, { encoding: "utf8", maxBuffer: 1 << 26 }));
    return ledger({ repository, now, live, queues, annotated, classified, readiness, held, openIssues });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._][A-Za-z0-9._-]*$/u;

runCli({
  url: import.meta.url,
  name: "ledger.mjs",
  commands: {
    read: ({ repository }) => {
      if (!REPOSITORY.test(repository ?? "")) {
        throw new Error("--repository must be owner/name");
      }
      return JSON.stringify(readLedger({ repository }));
    },
  },
});

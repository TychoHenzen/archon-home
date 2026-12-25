// The checks a queue run makes before it takes a root, and the ones a run that
// holds a root makes before its first step.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { flagOption } from "../../archon-shared/scripts/cli.mjs";
import { pinnedRoot } from "../../archon-shared/scripts/dod-guard.mjs";
import { checkoutReady, repositoryReady } from "./checkout.mjs";
import { pushProblem } from "./repository.mjs";
import { ownersOf } from "./route.mjs";
import { timeoutFor } from "./deadline.mjs";

// review-pr scans with quality-guard, so a missing or disabled one would stop
// the first review after every earlier stage had already spent.
export function guardProblem(plugins) {
  const guard = plugins.find((plugin) => String(plugin.id).startsWith("quality-guard@"));
  if (!guard) {
    return "claude plugin list shows no quality-guard@ entry; review-pr cannot scan";
  }
  return guard.enabled ? "" : `quality-guard is disabled; run: claude plugin enable ${guard.id}`;
}

// Every tick runs this, and most ticks pick nothing, so it holds only the
// local checks and the one read that names the repository. What only a run
// that holds a root needs is proved once pick has picked one (provePicked).
// `dir` is the run's $ARTIFACTS_DIR. A tick that `inPlace` has no worktree to
// check.
export function preflight({ dir, queue, inPlace = false }) {
  ownersOf(queue);
  const repository = inPlace ? repositoryReady() : checkoutReady();
  mkdirSync(join(dir, "pbi"), { recursive: true });
  return { repository };
}

// The queues' preflight node: the checks above, after the node's pin step,
// and `dod_guard`, the dod-guard export that step took for this run, which
// every session of the run reads. quick-pbi, which the owner starts by hand,
// runs preflight alone and reads the owner's checkout. `--in-place=true` is
// a tick's, which has no worktree.
export function queuePreflight(args) {
  const dodGuard = pinnedRoot();
  const inPlace = flagOption(args["in-place"] ?? "false", "--in-place");
  return { ...preflight({ ...args, inPlace }), dod_guard: dodGuard };
}

const pluginListing = (repo, timeout) =>
  execFileSync("claude", ["plugin", "list", "--json"], { cwd: repo, encoding: "utf8", timeout });

// The build and merge queues push and review, so a run of theirs that holds
// a root proves push access and saves the plugin list review-prep reads, at
// `registry`, before its first step. The push probe is a network call and
// the listing starts the Claude CLI, so a tick that picked nothing runs
// neither, and neither does a pick-only run, which runs no step. The refine
// queue edits only issues. `probe` and `listing` are the tests' seams.
export function provePicked({ state }, { queue, registry, deadline = null }, seams = {}) {
  if (state !== "picked" || queue === "refine") {
    return;
  }
  if (!registry) {
    throw new Error(`the ${queue} queue's pick needs --registry, the file the plugin list is saved to`);
  }
  const problem = accessProblem(registry, { ...seams, deadline });
  if (problem) {
    throw new Error(problem);
  }
}

// Why this run cannot push or review, or "": the push probe first, and then
// the plugin list, which is saved at `registry` whatever it holds.
function accessProblem(registry, { probe = pushProblem, listing = pluginListing, deadline = null }) {
  const repo = process.cwd();
  const refused = probe(repo, { deadline });
  if (refused) {
    return refused;
  }
  timeoutFor(deadline);
  const listed = listing(repo, timeoutFor(deadline) || undefined);
  const problem = guardProblem(JSON.parse(listed));
  if (problem) return problem;
  timeoutFor(deadline);
  writeFileSync(registry, `${listed}\n`);
  return "";
}

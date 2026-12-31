// Dispatch starts the independent retry sweep in a bounded subprocess.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { flagOption } from "../../archon-shared/scripts/cli.mjs";

// An isolated maintenance call, not a second preview or build tick. Failure
// leaves the stage plan intact and the next dispatch retries the sweep.
function retryDeferredBuild({ dir, repository, pack, mode }) {
  const script = join(pack, "archon-pbi", "scripts", "dispatch-retry.mjs");
  const args = [script, "retry", `--dir=${dir}`, `--repository=${repository}`, `--mode=${mode}`];
  const result = spawnSync(process.execPath, args,
    { cwd: process.cwd(), encoding: "utf8", timeout: 9 * 60_000 });
  const said = result.stdout || result.stderr || result.error?.message || result.status;
  process.stderr.write(`automatic hold retry: ${String(said).trim()}\n`);
}

export function retryIfDeferred(plan, { dry, dir, repository, pack }, retry = retryDeferredBuild) {
  const build = plan.decisions.find(({ stage }) => stage === "build");
  if (flagOption(dry, "dry_run") || build?.action !== "skip") return;
  const mode = /^(busy|idle):/u.exec(build.reason)?.[1];
  if (mode) retry({ dir, repository, pack, mode });
}

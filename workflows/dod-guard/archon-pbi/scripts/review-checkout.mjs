// The check of the shared checkout after the four judges ran.
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { at, exec, readJson } from "./review-io.mjs";
import { oneLine } from "./review-steps.mjs";

export const SCRATCH = "checkout-scratch";

// Archon's `mutates_checkout: false` cannot tell which parallel judge wrote a
// file, so it failed all four judges for one scratch file (run d7e6c267).
// A changed or staged path stops the review. A new untracked path is a judge's
// scratch and moves out of the checkout, so no judge runs again.
function moveScratch(dir, root, paths) {
  for (const path of paths) {
    const dest = join(at(dir, SCRATCH), path);
    mkdirSync(dirname(dest), { recursive: true });
    // Git lists an untracked nested repository as one folder entry.
    cpSync(join(root, path), dest, { recursive: true, force: true, verbatimSymlinks: true });
    rmSync(join(root, path), { recursive: true, force: true });
  }
}

export function settleCheckout(dir) {
  const { root } = readJson(at(dir, "brief.json"));
  const entries = exec("git", ["status", "--porcelain=v1", "-z", "--untracked-files=all"], root)
    .split("\0")
    .filter((entry) => entry !== "");
  const changed = entries.filter((entry) => !entry.startsWith("?? "));
  if (changed.length > 0) {
    throw new Error(`a judge changed a tracked file in the checkout: ${oneLine(changed.join("; "))}`);
  }
  moveScratch(dir, root, entries.map((entry) => entry.slice(3)));
}

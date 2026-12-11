// Where these workflows find dod-guard. Archon and dod-guard are separate
// repositories: the workflows live here, and they read dod-guard's skills,
// agents, standards and scripts from a copy of it.
//
// A pbi queue run reads the export of GitHub's master that its preflight
// pinned (dod-guard-copy.mjs), so a merged dod-guard fix reaches the next run
// with no manual pull, and the run keeps that export to its end. The
// pbi-ask and pbi-queue-alert runs a queue starts pin themselves the same
// way. The workflows the owner starts by hand and the tests read the owner's
// own checkout, which the command prompts of those workflows name as a
// literal path, so change both together.
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readPin } from "./dod-guard-copy.mjs";

// ASSUMPTION: dod-guard is cloned at ~/mcp-servers/dod-guard on this machine.
export const OWNER_DOD_GUARD = "C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard";

// The run's pin, or null. ARTIFACTS_DIR is the run's own folder, which Archon
// gives every bash node of the run, the included workflows' nodes too. A
// session that starts a pack script passes it on the command line.
const pinOf = (env) => (env.ARTIFACTS_DIR ? readPin(env.ARTIFACTS_DIR) : null);

export function rootOf(env = process.env) {
  return pinOf(env)?.root ?? OWNER_DOD_GUARD;
}

// The root a pbi queue's preflight hands its sessions. A run with no pin fails
// here, so a queue whose preflight lost its pin step stops before a session
// could read the owner's checkout instead.
export function pinnedRoot(env = process.env) {
  const pin = pinOf(env);
  if (!pin) {
    throw new Error(
      "this run has no dod-guard pin: a pbi queue's preflight runs archon-shared/scripts/dod-guard-copy.mjs pin " +
        "before anything reads dod-guard",
    );
  }
  return pin.root;
}

export const DOD_GUARD = rootOf();

export function dodGuardPath(...parts) {
  return join(DOD_GUARD, ...parts);
}

export function importDodGuard(...parts) {
  return import(pathToFileURL(dodGuardPath(...parts)).href);
}

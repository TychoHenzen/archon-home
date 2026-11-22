// Where these workflows find dod-guard. Archon and dod-guard are separate
// repositories: the workflows live here, and they read dod-guard's skills,
// agents, standards and scripts from its own checkout. The command prompts
// name the same root as a literal path, so change both together.
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// ASSUMPTION: dod-guard is cloned at ~/mcp-servers/dod-guard on this machine.
export const DOD_GUARD = "C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard";

export function dodGuardPath(...parts) {
  return join(DOD_GUARD, ...parts);
}

export function importDodGuard(...parts) {
  return import(pathToFileURL(dodGuardPath(...parts)).href);
}

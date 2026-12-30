import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { writeManifest } from "../../archon-shared/mcp/scoped-files.mjs";
import { REQUEST_FILE } from "./refine-spec-request.mjs";

const SPEC_FILE = "refined-spec.md";

function trackedFiles(checkout) {
  return execFileSync("git", ["ls-files", "-z", "--cached"], {
    cwd: checkout,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  }).split("\0").filter(Boolean);
}

export function writePreparationManifest(context) {
  writeManifest(context.artifacts, "refine-files.json", {
    read: {
      checkout: { root: context.checkout, tracked: trackedFiles(context.checkout) },
      dod_guard: context.guidance,
      other_issues: context.otherIssues,
      source: context.source,
    },
    write: {
      spec: join(context.artifacts, SPEC_FILE),
      addressed_request: join(context.artifacts, REQUEST_FILE),
    },
  });
}

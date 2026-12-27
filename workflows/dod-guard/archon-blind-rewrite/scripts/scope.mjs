import { execFileSync } from "node:child_process";
import { readFileSync, lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { pathParts } from "../../archon-shared/mcp/scoped-edit.mjs";
import { writeManifest } from "../../archon-shared/mcp/scoped-files.mjs";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { dodGuardPath } from "../../archon-shared/scripts/dod-guard.mjs";

export function prepareScope({ dir, repo, target, phase }, leaks) {
  const checkout = realpathSync(repo);
  const artifacts = realpathSync(dir);
  const selected = join(checkout, ...pathParts(target));
  const type = lstatSync(selected);
  const plain = type.isDirectory() || (type.isFile() && type.nlink === 1);
  if (realpathSync(selected) !== selected || !plain) {
    throw new Error("The rewrite target must be an unlinked file or directory");
  }
  const tracked = execFileSync("git", ["ls-files", "-z", "--cached"], {
    cwd: checkout, encoding: "utf8", windowsHide: true, maxBuffer: 4 * 1024 * 1024,
  }).split("\0").filter(Boolean);
  const contract = join(artifacts, "contract.md");
  let scopes;
  if (phase === "contract") {
    scopes = {
      read: {
        checkout: { root: checkout, tracked },
        target: selected,
        role: dodGuardPath("agents", "blind-prose-contract-extractor.md"),
      },
      write: { contract, verbatim: join(artifacts, "verbatim.txt") },
    };
  } else if (phase === "writer") {
    if (!Array.isArray(leaks)) throw new Error("Expected a list of repository-relative leak paths");
    const excluded = [target, ...leaks].map((path) => pathParts(path).join("/").toLowerCase());
    scopes = {
      read: {
        checkout: { root: checkout, tracked: tracked.filter((path) => {
          const lower = path.toLowerCase();
          return !excluded.some((prefix) => lower === prefix || lower.startsWith(`${prefix}/`));
        }) },
        contract,
        answer: join(artifacts, "answer.md"),
        role: dodGuardPath("agents", "blind-prose-writer.md"),
        draft: selected,
      },
      replacement: { checkout, target, directory: type.isDirectory() },
    };
  } else {
    throw new Error("Unknown blind-rewrite file scope");
  }
  writeManifest(artifacts, "rewrite-files.json", scopes);
  return "";
}

runCli({
  url: import.meta.url,
  name: "blind-rewrite scope",
  required: ["dir", "repo", "target", "phase"],
  commands: {
    prepare: (args) =>
      prepareScope(args, args.phase === "writer" ? JSON.parse(readFileSync(0, "utf8")).leak_paths : []),
  },
});

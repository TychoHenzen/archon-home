import { realpathSync } from "node:fs";
import { join } from "node:path";
import { writeManifest } from "../../archon-shared/mcp/scoped-files.mjs";
import { dodGuardPath } from "../../archon-shared/scripts/dod-guard.mjs";
import { forbidden, git, readJson } from "./common.mjs";

function traceNames(rows) {
  return rows.map(({ k }) => {
    if (!Number.isSafeInteger(k) || k < 1 || k > 6) throw new Error("Invalid trace number");
    return `trace-${k}.txt`;
  });
}

export function prepareScope({ dir, repo, phase }) {
  const artifacts = realpathSync(dir);
  const file = (name) => join(artifacts, name);
  const files = (names) => Object.fromEntries(names.map((name) => [name, file(name)]));
  const skill = dodGuardPath("skills", "skill-debug", "SKILL.md");
  if (phase === "compare") {
    const { runs } = readJson(file("pair.json"));
    writeManifest(artifacts, "debug-files.json", {
      read: files(["pair.json", ...traceNames(runs)]),
      write: files(["contrast.json"]),
    });
    return "";
  }
  const root = realpathSync(repo);
  const tracked = git(root, ["ls-files", "-z"]).split("\0").filter((path) => path && !forbidden(path));
  if (phase === "diagnose") {
    const { traces } = readJson(file("traces.json"));
    const { path } = readJson(file("target.json"));
    if (!tracked.includes(path)) throw new Error("The skill is no longer tracked");
    writeManifest(artifacts, "debug-files.json", {
      read: {
        skill,
        target: join(root, path),
        checkout: { root, tracked },
        ...files(["target.json", "runs.txt", "traces.json", ...traceNames(traces)]),
      },
      write: files(["report.md", "findings.json"]),
    });
  } else if (phase === "finding") {
    const { file: approved } = readJson(file("current.json"));
    if (!tracked.includes(approved) || !approved.endsWith(".md")) {
      throw new Error("The approved edit is not a tracked Markdown file");
    }
    const target = join(root, approved);
    writeManifest(artifacts, "debug-files.json", {
      read: { skill, target, ...files(["current.json", "report.md"]) },
      replace: { target },
    });
  } else {
    throw new Error("Unknown skill-debug file scope");
  }
  return "";
}

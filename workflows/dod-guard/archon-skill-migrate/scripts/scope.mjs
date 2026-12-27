import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { writeManifest } from "../../archon-shared/mcp/scoped-files.mjs";
import { WRITER_INPUTS } from "./gates.mjs";

export function prepareScope({ dir, repo, target, pack, phase, leaks }) {
  const artifacts = realpathSync(dir);
  const pinned = realpathSync(pack);
  const role = (name) => join(pinned, "agents", `${name}.md`);
  const skill = join(pinned, "skills", "skill-migrate", "SKILL.md");
  const files = (names) => Object.fromEntries(names.map((name) => [name, join(artifacts, name)]));
  const writerInputs = files([...WRITER_INPUTS, "approvals.json", "corrections.md"]);
  if (target !== undefined && target.split("/").some((part) =>
    !part || part === "." || part === ".." || part.toLowerCase() === ".git" || /[:\\\0]/u.test(part)
  )) throw new Error("Expected a repository-relative skill migration target");
  let read;
  let write;
  switch (phase) {
    case "inventory": {
      const checkout = realpathSync(repo);
      const tracked = execFileSync("git", ["ls-files", "-z", "--cached"], {
        cwd: checkout, encoding: "utf8", windowsHide: true, maxBuffer: 4 * 1024 * 1024,
      }).split("\0").filter(Boolean);
      read = {
        skill,
        checkout: { root: checkout, tracked },
        target: join(checkout, target),
        ...files(["baseline.json", "baseline.txt"]),
      };
      write = files(["inventory.md"]);
      break;
    }
    case "extract":
      read = {
        role: role("blind-prose-contract-extractor"),
        target: join(realpathSync(repo), target),
        ...files(["baseline.json", "inventory.md"]),
      };
      write = files(["contract.md"]);
      break;
    case "classify":
      read = { role: role("migration-analyst"), ...files(["contract.md", "inventory.md", "baseline.json"]) };
      write = files(["classification.md", "cuts.json"]);
      break;
    case "reword": {
      const names = leaks.split(",");
      if (names.some((name) => !WRITER_INPUTS.includes(name))) throw new Error("Unexpected writer input in leak scan");
      write = files(names);
      read = { ...write, ...files(["leak.md"]), target: join(realpathSync(repo), target) };
      break;
    }
    case "writer":
      read = { skill, role: role("blind-prose-writer"), ...writerInputs, ...files(["feedback.md"]) };
      write = files(["body.md"]);
      break;
    case "audit":
      read = {
        role: role("blind-gap-auditor"),
        ...writerInputs,
        ...files(["migrated.md"]),
        original: join(artifacts, "original", target),
      };
      write = files(["audit.md"]);
      break;
    case "repair":
      write = files(["body.md"]);
      read = { role: role("blind-prose-writer"), ...writerInputs, ...write, ...files(["audit.md"]) };
      break;
    default:
      throw new Error("Unknown skill-migrate file scope");
  }
  writeManifest(artifacts, "migrate-files.json", { read, write });
  return "";
}

import { execFileSync } from "node:child_process";
import { join } from "node:path";

export function gh(args, cwd) {
  return execFileSync("gh", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  });
}

export function refineRequestAction({ dodGuard, repository, issue, action, comments }) {
  const script = join(dodGuard, "skills", "refine-backlog-item", "scripts", "refine-request.mjs");
  const args = [
    script,
    `--action=${action}`,
    `--repository=${repository}`,
    `--issue=${issue}`,
  ];
  if (comments !== undefined) args.push(`--comments=${comments.join(",")}`);
  return JSON.parse(execFileSync(process.execPath, args, {
    encoding: "utf8",
    windowsHide: true,
  }));
}

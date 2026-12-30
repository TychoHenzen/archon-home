import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { validateSpec } from "./refine-spec-validation.mjs";

export function publishSpec({ file, dodGuard, issue, repository, artifacts, runGh }) {
  const body = validateSpec(readFileSync(file, "utf8"));
  writeFileSync(file, body, "utf8");
  execFileSync(
    process.execPath,
    [join(dodGuard, "lib", "github-text-check.mjs"), "--kind=issueBody", `--file=${file}`],
    { encoding: "utf8", windowsHide: true, stdio: "pipe" },
  );
  runGh(["issue", "edit", issue, "--repo", repository, "--body-file", file], artifacts);
  const readback = JSON.parse(runGh([
    "issue",
    "view",
    issue,
    "--repo",
    repository,
    "--json",
    "body",
  ], artifacts));
  if (readback.body !== body) {
    throw new Error(`GitHub did not read back the refined body for issue #${issue}`);
  }
}

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { validateSpec } from "./refine-spec-validation.mjs";

function checkText(file, dodGuard) {
  try {
    execFileSync(
      process.execPath,
      [join(dodGuard, "lib", "github-text-check.mjs"), "--kind=issueBody", `--file=${file}`],
      { encoding: "utf8", windowsHide: true, stdio: "pipe" },
    );
  } catch (error) {
    const detail = String(error.stdout ?? "").trim();
    if (!detail) throw error;
    throw new Error(`refined issue body failed github-text-check: ${detail}`, { cause: error });
  }
}

export function publishSpec({ file, dodGuard, issue, repository, artifacts, runGh }) {
  const body = validateSpec(readFileSync(file, "utf8"));
  writeFileSync(file, body, "utf8");
  checkText(file, dodGuard);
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

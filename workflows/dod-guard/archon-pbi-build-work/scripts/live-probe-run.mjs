import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { digest, execute } from "./live-probe-support.mjs";

const WORKFLOW_NAME = "archon-home-branch-probe";
const WORKFLOW_FILE = `${WORKFLOW_NAME}.yaml`;

function installProbeFiles(pack, home, project) {
  const installedPack = join(home, "workflows", "dod-guard");
  const projectWorkflows = join(project, ".archon", "workflows");
  const workflowPack = join(installedPack, WORKFLOW_NAME);
  mkdirSync(join(home, "workflows"), { recursive: true });
  mkdirSync(projectWorkflows, { recursive: true });
  cpSync(pack, installedPack, { recursive: true });
  const installedDigest = digest(installedPack);
  cpSync(join(workflowPack, WORKFLOW_FILE), join(projectWorkflows, WORKFLOW_FILE));
  const scripts = join(installedPack, "archon-pbi-build-work", "scripts");
  for (const file of ["live-probe.mjs", "live-probe-run.mjs", "live-probe-support.mjs"]) {
    cpSync(join(scripts, file), join(projectWorkflows, file));
  }
  return { installedPack, installedDigest };
}

function branchRevision(pack) {
  const revision = execute("git", ["-C", pack, "rev-parse", "HEAD"]);
  if (revision.status !== 0) throw new Error(`git rev-parse failed: ${revision.stderr}`);
  const dirty = execute("git", ["-C", pack, "status", "--porcelain"]);
  if (dirty.status !== 0) throw new Error(`git status failed: ${dirty.stderr}`);
  if (dirty.stdout.trim()) {
    throw new Error("the branch pack must be committed before live probes can name its revision");
  }
  return revision.stdout.trim();
}

function collectProbe(cli, projectName, project, revision, mode, env) {
  const result = execute(
    cli,
    [
      "workflow", "try", "--workflow", WORKFLOW_NAME, "--project", projectName,
      "--source", project, "--input", `mode=${mode}`, "--input", `revision=${revision}`,
    ],
    { env },
  );
  const output = `${result.stdout}${result.stderr}`;
  const runId = output.match(/Started workflow run ([0-9a-f-]{36})/iu)?.[1];
  if (!runId) throw new Error(`Archon did not report a probe run ID:\n${output}`);
  const expectedStatus = mode === "success" ? 0 : 1;
  if (result.status !== expectedStatus) {
    throw new Error(`The ${mode} probe exited ${result.status}, expected ${expectedStatus}:\n${output}`);
  }
  const expectedResult = mode === "success" ? "branch probe passed" : "probe input rejected";
  if (!output.includes(expectedResult) || !output.includes(revision)) {
    throw new Error(`The ${mode} probe did not report ${expectedResult} and revision ${revision}:\n${output}`);
  }
  return { mode, runId, revision, result: expectedResult };
}

export function runProbe(options) {
  const pack = resolve(options.pack);
  const scratch = resolve(options.scratch);
  const revision = branchRevision(pack);
  const sandbox = mkdtempSync(join(scratch, "live-probe-"));
  const home = join(sandbox, "home");
  const project = join(sandbox, "project");
  const projectName = `branch-probe-${process.pid}`;
  const cli = options.cli ?? "archon";

  try {
    const { installedPack, installedDigest } = installProbeFiles(pack, home, project);
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith("ARCHON_")),
    );
    env.ARCHON_HOME = home;
    const added = execute(
      cli,
      ["project", "add", `--path=${project}`, "--folder", `--name=${projectName}`, "--json"],
      { env },
    );
    if (added.status !== 0) throw new Error(`archon project add failed: ${added.stderr || added.stdout}`);

    const probes = ["success", "reject"].map((mode) =>
      collectProbe(cli, projectName, project, revision, mode, env));
    if (digest(installedPack) !== installedDigest) {
      throw new Error("the installed branch pack changed during the live probes");
    }
    process.stdout.write(`${JSON.stringify({ state: "passed", installedPack: "unchanged", probes }, null, 2)}\n`);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

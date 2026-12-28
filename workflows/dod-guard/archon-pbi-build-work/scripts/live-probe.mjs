import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import process from "node:process";

const WORKFLOW_NAME = "archon-home-branch-probe";
const WORKFLOW_FILE = `${WORKFLOW_NAME}.yaml`;

function digest(directory) {
  const hash = createHash("sha256");
  function add(folder, relative = "") {
    for (const entry of readdirSync(folder, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
      const path = join(folder, entry.name);
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        add(path, name);
      } else if (entry.isFile()) {
        hash.update(name);
        hash.update(readFileSync(path));
      }
    }
  }
  add(directory);
  return hash.digest("hex");
}

function execute(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", windowsHide: true, ...options });
  if (result.error) throw result.error;
  return result;
}

function target(options) {
  const { mode, revision } = options;
  if (!revision || !/^[0-9a-f]{40}$/iu.test(revision)) {
    throw new Error("revision must be a full Git commit SHA");
  }
  if (mode === "reject") {
    process.stderr.write(`probe input rejected (branch ${revision})\n`);
    process.exitCode = 1;
    return;
  }
  if (mode !== "success") throw new Error(`mode must be success or reject; got ${mode ?? ""}`);
  process.stdout.write(`${JSON.stringify({ revision, result: "branch probe passed" })}\n`);
}

function run(options) {
  const pack = resolve(options.pack);
  const scratch = resolve(options.scratch);
  const projectName = `branch-probe-${process.pid}`;
  const sandbox = mkdtempSync(join(scratch, "live-probe-"));
  const home = join(sandbox, "home");
  const project = join(sandbox, "project");
  const installedPack = join(home, "workflows", "dod-guard");
  const projectWorkflows = join(project, ".archon", "workflows");
  const workflowPack = join(installedPack, "archon-home-branch-probe");
  const targetScript = join(installedPack, "archon-pbi-build-work", "scripts", "live-probe.mjs");
  const cli = options.cli ?? "archon";
  const env = { ...process.env, ARCHON_HOME: home };

  try {
    mkdirSync(join(home, "workflows"), { recursive: true });
    mkdirSync(projectWorkflows, { recursive: true });
    cpSync(pack, installedPack, { recursive: true });
    const installedDigest = digest(installedPack);
    cpSync(join(workflowPack, WORKFLOW_FILE), join(projectWorkflows, WORKFLOW_FILE));
    cpSync(targetScript, join(projectWorkflows, "live-probe.mjs"));

    const added = execute(cli, ["project", "add", `--path=${project}`, "--folder", `--name=${projectName}`, "--json"], { env });
    if (added.status !== 0) throw new Error(`archon project add failed: ${added.stderr || added.stdout}`);

    const revisionResult = execute("git", ["-C", pack, "rev-parse", "HEAD"]);
    if (revisionResult.status !== 0) throw new Error(`git rev-parse failed: ${revisionResult.stderr}`);
    const revision = revisionResult.stdout.trim();
    const dirtyResult = execute("git", ["-C", pack, "status", "--porcelain"]);
    if (dirtyResult.status !== 0) throw new Error(`git status failed: ${dirtyResult.stderr}`);
    if (dirtyResult.stdout.trim()) throw new Error("the branch pack must be committed before live probes can name its revision");

    const results = [];
    for (const mode of ["success", "reject"]) {
      const result = execute(
        cli,
        [
          "workflow",
          "try",
          "--workflow",
          WORKFLOW_NAME,
          "--project",
          projectName,
          "--source",
          project,
          "--input",
          `mode=${mode}`,
          "--input",
          `revision=${revision}`,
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
      results.push({ mode, runId, revision, result: expectedResult });
    }

    if (digest(installedPack) !== installedDigest) {
      throw new Error("the installed branch pack changed during the live probes");
    }
    process.stdout.write(`${JSON.stringify({ state: "passed", installedPack: "unchanged", probes: results }, null, 2)}\n`);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

function argumentsOf(argv) {
  const [action, ...args] = argv;
  const options = Object.fromEntries(
    args.map((argument) => {
      const match = /^--([\w-]+)=(.*)$/su.exec(argument);
      return match ? [match[1], match[2]] : [argument, ""];
    }),
  );
  return { action, options };
}

const { action, options } = argumentsOf(process.argv.slice(2));
try {
  if (action === "target") target(options);
  else if (action === "run" && options.pack && options.scratch) run(options);
  else throw new Error("usage: live-probe.mjs target --mode=<success|reject> --revision=<sha> | run --pack=<folder> --scratch=<folder>");
} catch (error) {
  process.stderr.write(`live-probe.mjs: ${error.message}\n`);
  process.exitCode = 1;
}

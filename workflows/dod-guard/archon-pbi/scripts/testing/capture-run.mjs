// A render run for the capture command of render-cli.mjs: a repository, a base,
// the default branch's tool folder with a stand-in for write-off's capture
// tool, and the state.json that the start step writes, shot keys included.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { commitAll, git, initRepo, scratch } from "../../../archon-shared/scripts/testing.mjs";
import { toolKeys } from "../render.mjs";
import { CAPTURE_GD } from "./capture-gd.mjs";
import { PNG_FRAME_SOURCE } from "./frames.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "render-cli.mjs");
export const PROFILE = { tool: "tools/capture.mjs", reader: "tools/capture.gd" };

// Saves one frame per shot from the project's game.txt and the shot. A
// disk-full.txt maps a shot to "empty" or "short" (a full disk, exit 0); a
// tool-fails.txt makes the tool print its text and exit 1.
export const STAND_IN_TOOL = `import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
${PNG_FRAME_SOURCE}
const flag = (name) => process.argv.find((arg) => arg.startsWith("--" + name + "=")).slice(name.length + 3);
const shots = JSON.parse(readFileSync(flag("shots"), "utf8"));
const game = readFileSync(join(flag("project"), "game.txt"), "utf8");
const full = join(flag("project"), "disk-full.txt");
const broken = join(flag("project"), "tool-fails.txt");
if (existsSync(broken)) {
  console.log(readFileSync(broken, "utf8"));
  process.exit(1);
}
const faults = existsSync(full) ? JSON.parse(readFileSync(full, "utf8")) : {};
mkdirSync(flag("out"), { recursive: true });
shots.forEach((shot, index) => {
  const file = String(index).padStart(2, "0") + "-" + shot.name + ".png";
  const frame = pngFrame(game + JSON.stringify(shot));
  const left = { empty: frame.subarray(0, 0), short: frame.subarray(0, 20) }[faults[shot.name]] ?? frame;
  writeFileSync(join(flag("out"), file), left);
});
`;

const folders = (t) => ["base-", "tool-", "run-"].map((prefix) => scratch(t, `capture-run-${prefix}`));

// `script` is the capture script of the default branch's tool.
export function captureRun(t, script = CAPTURE_GD) {
  const repo = initRepo(t, "capture-run-repo-");
  writeFileSync(join(repo, "game.txt"), "new game\n");
  commitAll(repo);
  const [baseDir, toolDir, root] = folders(t);
  writeFileSync(join(baseDir, "game.txt"), "old game\n");
  mkdirSync(join(toolDir, "tools"));
  writeFileSync(join(toolDir, PROFILE.tool), STAND_IN_TOOL);
  writeFileSync(join(toolDir, PROFILE.reader), script);
  const dir = join(root, "render");
  mkdirSync(dir);
  const head = git(repo, ["rev-parse", "HEAD"]);
  const shotKeys = toolKeys(PROFILE, toolDir, "main");
  const tool = join(toolDir, PROFILE.tool);
  const state = { issue: 7, repository: "o/r", kind: "feature", repo, branch: "codex/7-x", base: "b".repeat(40), head };
  const examples = [{ id: "E1", name: "wave" }];
  const godot = { before: "godot", after: "godot" };
  const run = { ...state, baseDir, toolDir, tool, godot, shotKeys, examples };
  writeFileSync(join(dir, "state.json"), JSON.stringify(run));
  const fillDisk = (project, faults) => writeFileSync(join(project, "disk-full.txt"), JSON.stringify(faults));
  const capture = (shots) => {
    const file = join(root, "request.json");
    writeFileSync(file, JSON.stringify(shots));
    return spawnSync(process.execPath, [CLI, "capture", `--dir=${dir}`, `--shots=${file}`], { encoding: "utf8" });
  };
  const failTool = (project, text) => writeFileSync(join(project, "tool-fails.txt"), text);
  return { dir, capture, fillDisk, failTool, baseDir, repo };
}

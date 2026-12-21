// The render gate (owner, 2026-12-05) between a spec build and its draft pull
// request. On 2026-12-05 the owner of write-off said the game looked the same
// as its first prototype after more than 30 PBIs, and no step of this
// workflow had ever looked at the rendered game. So in a repository with a
// render profile, a feature, a design change or a bug reaches its pull
// request only once frames of the real game, rendered from the base and from
// the branch, show the examples a player observes. render-cli.mjs runs it.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { git } from "./build-start.mjs";
import { readShotKeys } from "./shot-keys.mjs";
import { refusalLines } from "./shot-refusal.mjs";
import { CHORE, RENDER_HELD, RENDER_PASSED, specKind } from "./spec.mjs";

// ASSUMPTION: the gate runs on write-off alone, like the test-first profiles
// in tdd.mjs, because write-off is the one repository whose owner reported
// the problem and the one with a capture tool. `tool` is the repository's
// own capture command (write-off's tools/godot-capture/capture.mjs), which
// takes --godot, --project, --shots and --out and exits 0 only when it saved
// every shot. `project` is the file that pins the engine, and `godot` gives
// the path of the console build of an engine version.
// ASSUMPTION: the owner installs each Godot release side by side under
// C:/Development in the folder Godot's own download unpacks to, as 4.7.1 and
// 4.7.2 are on 2026-12-05.
const godotConsole = (version) => `C:/Development/Godot_v${version}-stable_mono_win64/Godot_v${version}-stable_mono_win64_console.exe`;

export const RENDER_PROFILES = {
  "TychoHenzen/write-off": {
    tool: "tools/godot-capture/capture.mjs",
    // The scene script that reads each shot, which says what keys a shot may have.
    reader: "tools/godot-capture/capture.gd",
    project: "WriteOff.csproj",
    godot: godotConsole,
  },
};

// The engine that renders one side: the version the side's own project pins
// with its Godot.NET.Sdk. The commit that upgrades Godot so renders its base
// with the old engine and its branch with the new one, and a project built
// for one engine is never run by another.
export function engineOf(profile, projectDir) {
  const file = join(projectDir, profile.project);
  const pinned = existsSync(file) ? /Sdk="Godot\.NET\.Sdk\/([\w.-]+)"/u.exec(readFileSync(file, "utf8")) : null;
  if (!pinned) {
    throw new Error(`${file} pins no Godot.NET.Sdk version`);
  }
  const godot = profile.godot(pinned[1]);
  if (!existsSync(godot)) {
    throw new Error(`${profile.project} pins Godot ${pinned[1]}, which is not installed at ${godot}`);
  }
  return godot;
}

export const VERDICTS = new Set(["shown", "missing", "offscreen"]);
const SHOT_NAME = /^[a-z0-9][a-z0-9-]{0,40}$/u;
const EXAMPLE_ID = /^E\d+$/u;

// Whether the gate applies to an issue: every spec kind a player observes
// (feature, design, bug) in a repository with a render profile. A chore
// changes nothing a player sees, and a plan-flow issue has no examples.
export function gateOf(repository, body) {
  const kind = specKind(body);
  if (kind === null || kind === CHORE) {
    return { apply: false, kind, reason: `it is ${kind === null ? "no spec" : "a chore"}, which changes nothing a player sees` };
  }
  if (!RENDER_PROFILES[repository]) {
    return { apply: false, kind, reason: `${repository} has no render profile` };
  }
  return { apply: true, kind, reason: "" };
}

const submodulePaths = (repo) => {
  if (!existsSync(join(repo, ".gitmodules"))) {
    return [];
  }
  const result = spawnSync("git", ["config", "-f", ".gitmodules", "--get-regexp", "path"], { cwd: repo, encoding: "utf8", windowsHide: true });
  return result.stdout
    .split(/\r?\n/u)
    .map((line) => line.split(" ").slice(1).join(" ").trim())
    .filter(Boolean);
};

// Checks the base commit out in its own worktree, with each submodule as a
// worktree of the run's own submodule clone at the commit the base records.
// A junction to the run's submodule would let the capture's import write
// into it, so each gets a checkout of its own.
export function mountBase(repo, baseDir, commit) {
  git(repo, ["worktree", "add", "--detach", "-f", baseDir, commit]);
  for (const path of submodulePaths(repo)) {
    const pointer = git(repo, ["rev-parse", `${commit}:${path}`]);
    rmSync(join(baseDir, path), { recursive: true, force: true });
    git(join(repo, path), ["worktree", "add", "--detach", "-f", join(baseDir, path), pointer]);
  }
}

// Checks the default branch `ref` out, without its submodules, for the
// capture tool, which renders both sides from there and never from the
// issue's branch. A branch cut before the tool landed has no tool, and a
// build that may change any file must not change the tool that judges it.
export function mountTool(repo, toolDir, ref, tool) {
  git(repo, ["worktree", "add", "--detach", "-f", toolDir, ref]);
  if (!existsSync(join(toolDir, tool))) {
    throw new Error(`${ref} has no ${tool}, the capture tool the render check runs`);
  }
}

// The shot keys the default branch's capture tool knows, read from the tool's
// own scene script in its worktree and never from the issue's branch. A key
// that script does not read is ignored, so a shots file may not use one.
export function toolKeys(profile, toolDir, ref) {
  const file = join(toolDir, profile.reader);
  if (!existsSync(file)) {
    throw new Error(`${ref} has no ${profile.reader}, the script that says which shot keys the capture tool knows`);
  }
  try {
    return readShotKeys(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(
      `${profile.reader} on ${ref} reads its shots in a way the render check cannot follow (${error.message}), ` +
        "so the check cannot tell which shot keys the capture tool knows",
    );
  }
}

// Removes what mountBase or mountTool made. It never fails, because it runs
// in cleanup.
export function unmountBase(repo, baseDir) {
  const quiet = (cwd, args) => spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
  for (const path of submodulePaths(repo)) {
    quiet(join(repo, path), ["worktree", "remove", "--force", join(baseDir, path)]);
    quiet(join(repo, path), ["worktree", "prune"]);
  }
  quiet(repo, ["worktree", "remove", "--force", baseDir]);
  rmSync(baseDir, { recursive: true, force: true });
  quiet(repo, ["worktree", "prune"]);
}

export const BASE_PREFIX = "pbi-base-";

// Removes every base or tool worktree of the repository that a gate mounted,
// such as one a run left when its show or look session crashed before
// render-finish.
// ASSUMPTION: the build queue runs one root of a repository at a time (its
// busy check), so no other run's gate is using a base of this repository.
export function sweepBases(repo) {
  const result = spawnSync("git", ["worktree", "list", "--porcelain"], { cwd: repo, encoding: "utf8", windowsHide: true });
  const paths = String(result.stdout ?? "")
    .split(/\r?\n/u)
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length).trim())
    .filter((path) => basename(path).startsWith(BASE_PREFIX));
  for (const path of paths) {
    unmountBase(repo, path);
  }
  return paths;
}

// The shots the show session wrote: a list of capture shots, each with a
// unique name and the ids of the examples it means to show.
export function readShots(file, exampleIds) {
  const shots = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(shots) || shots.length === 0 || shots.length > 12) {
    throw new Error("the shots file must hold a list of 1 to 12 shots");
  }
  const names = new Set();
  for (const shot of shots) {
    if (!SHOT_NAME.test(String(shot?.name)) || names.has(shot.name)) {
      throw new Error(`every shot needs a unique lowercase name of letters, digits and dashes, not ${JSON.stringify(shot?.name)}`);
    }
    names.add(shot.name);
    const ids = Array.isArray(shot.examples) ? shot.examples : [];
    if (ids.length === 0 || !ids.every((id) => exampleIds.includes(id))) {
      throw new Error(`shot ${shot.name} must list the examples it shows, from ${exampleIds.join(", ")}`);
    }
  }
  return shots;
}

// The capture's file for shot `index`, as the capture tool names it.
export const shotFile = (index, name) => `${String(index).padStart(2, "0")}-${name}.png`;

const PNG_START = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_END_TYPE = Buffer.from("IEND");

// Whether a frame file holds a whole picture. A full disk leaves a frame of
// 0 bytes or one cut short, so a whole frame starts with the PNG signature
// and ends with the IEND chunk (its type, then a 4-byte checksum).
export function wholeFrame(file) {
  const bytes = readFileSync(file);
  return bytes.subarray(0, 8).equals(PNG_START) && bytes.length >= 20 && bytes.subarray(-8, -4).equals(PNG_END_TYPE);
}

// Each shot's before and after frames, and whether the two differ. The
// capture runs at a fixed frame rate, so the same commit and shots give
// byte-identical frames, and a frame that is the same bytes did not change.
// A frame that exists but is not whole is listed in `broken` and never makes
// the pair present or changed, because it differs from a picture by being blank.
export function pairsOf(dir, shots) {
  return shots.map((shot, index) => {
    const file = shotFile(index, shot.name);
    const before = join(dir, "before", file);
    const after = join(dir, "after", file);
    const sides = [["before", before], ["after", after]];
    const broken = sides.filter(([, path]) => existsSync(path) && !wholeFrame(path)).map(([side]) => side);
    const both = existsSync(before) && existsSync(after) && broken.length === 0;
    const changed = both && !readFileSync(before).equals(readFileSync(after));
    return { name: shot.name, file, before, after, present: both, changed, broken };
  });
}

// The sentence that names each shot and side whose frame is not whole, and the
// likely cause, or "" when every frame is whole.
export function brokenFrames(pairs) {
  const sentence = (pair, side) => `the ${side} frame of the shot ${pair.name} (${pair[side]}) is empty or cut short`;
  const named = pairs.flatMap((pair) => pair.broken.map((side) => sentence(pair, side)));
  if (named.length === 0) {
    return "";
  }
  return `The capture left frames with no whole picture: ${named.join("; ")}. A full disk can cause this.`;
}

export const pngCount = (folder) => (existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith(".png")).length : 0);

function verdictOf(example, verdicts, pairs) {
  const found = verdicts.find((verdict) => verdict?.id === example.id);
  if (!found || !VERDICTS.has(found.verdict)) {
    return { id: example.id, verdict: "missing", shots: [], reason: "The reviewer gave this example no verdict." };
  }
  const shots = Array.isArray(found.shots) ? found.shots.map(String) : [];
  const reason = String(found.reason ?? "").trim();
  if (found.verdict !== "shown") {
    return { id: example.id, verdict: found.verdict, shots, reason };
  }
  const cited = pairs.filter((pair) => shots.includes(pair.name));
  if (!cited.some((pair) => pair.changed)) {
    const why = cited.length === 0 ? "it cites no shot that was rendered" : "the frames it cites are the same before and after";
    return { id: example.id, verdict: "missing", shots, reason: `The reviewer called it shown, but ${why}.` };
  }
  return { id: example.id, verdict: "shown", shots, reason };
}

// The gate's verdict from the look session's per-example verdicts. An
// example passes when the reviewer saw it in a frame that changed, or, with
// a stated reason, when nothing on screen can show it. ASSUMPTION: a bug may
// be fixed with no example on screen (a crash or an error line), but a
// feature or a design change a player cannot see in any frame is the failure
// this gate exists for, so it needs at least one example shown.
export function judge({ kind, examples, verdicts, pairs }) {
  const results = examples.map((example) => verdictOf(example, verdicts ?? [], pairs));
  const offscreenWithoutReason = results.filter((result) => result.verdict === "offscreen" && result.reason === "");
  for (const result of offscreenWithoutReason) {
    result.verdict = "missing";
    result.reason = "The reviewer said no frame can show it, but gave no reason.";
  }
  const missing = results.filter((result) => result.verdict === "missing");
  const shown = results.filter((result) => result.verdict === "shown");
  const problems = missing.map((result) => `${result.id}: ${result.reason}`);
  if (missing.length === 0 && shown.length === 0 && kind !== "bug") {
    problems.push(`a ${kind} must show at least one example in the game, and the reviewer saw none on screen`);
  }
  return { passed: problems.length === 0, results, problems };
}

const cell = (text) => String(text ?? "").replace(/\|/gu, "/").replace(/\r?\n/gu, " ");

// The verdict's problems as one clause list, without each reason's own full
// stop, so the sentence around it ends with exactly one.
export const problemsOf = (verdict) => verdict.problems.map((problem) => problem.replace(/[.\s]+$/u, "")).join("; ");

// The issue comment that tells the owner what the gate saw and where the
// frames are. Archon runs on the owner's machine, so the folder is theirs.
export function commentOf({ verdict, dir, base, head, branch, refused = [] }) {
  const rows = verdict.results.map(
    (result) => `| ${result.id} | ${result.verdict} | ${cell(result.shots.join(", ")) || "none"} | ${cell(result.reason)} |`,
  );
  const outcome = verdict.passed
    ? "The render check passed, so the build goes on to its draft pull request."
    : `The render check held the build back: ${problemsOf(verdict)}. The next build of this issue is the plain build, which works on what the frames lack.`;
  return [
    verdict.passed ? RENDER_PASSED : RENDER_HELD,
    "## Render check",
    "",
    `The workflow rendered the game from the base (${base.slice(0, 8)}) and from \`${branch}\` (${head.slice(0, 8)}) with the same shots. A reviewer that saw only the frames and the examples judged each example.`,
    "",
    "| Example | Verdict | Shots | Reviewer's reason |",
    "| --- | --- | --- | --- |",
    ...rows,
    "",
    outcome,
    ...refusalLines(refused),
    "",
    `The frames are on the owner's machine in \`${dir}\`: \`before/\` holds the base and \`after/\` the branch.`,
  ].join("\n");
}

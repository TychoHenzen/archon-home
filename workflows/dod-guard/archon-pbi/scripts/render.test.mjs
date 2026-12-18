import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  BASE_PREFIX,
  commentOf,
  engineOf,
  gateOf,
  judge,
  mountBase,
  mountTool,
  pairsOf,
  readShots,
  RENDER_PROFILES,
  shotFile,
  sweepBases,
  unmountBase,
} from "./render.mjs";
import { pngFrame } from "./testing/frames.mjs";

const WRITE_OFF = "TychoHenzen/write-off";
const spec = (kind) => `<!-- archon:spec kind=${kind} -->\n\n## Request\n\nx\n\n## Examples\n\n### E1: crater\n\n- Observe: a crater\n`;
const examples = [
  { id: "E1", name: "crater" },
  { id: "E2", name: "emitters" },
];

const scratch = () => mkdtempSync(join(tmpdir(), "render-test-"));

test("gateOf applies the render check to every spec a player observes, in a repository with a render profile", () => {
  for (const kind of ["feature", "design", "bug"]) {
    assert.deepEqual(gateOf(WRITE_OFF, spec(kind)), { apply: true, kind, reason: "" });
  }
  assert.match(gateOf(WRITE_OFF, spec("chore")).reason, /a chore/u);
  assert.equal(gateOf(WRITE_OFF, spec("chore")).apply, false);
  assert.match(gateOf(WRITE_OFF, "## Outcome\n\nplan flow").reason, /no spec/u);
  assert.match(gateOf("o/r", spec("feature")).reason, /o\/r has no render profile/u);
});

test("readShots takes 1 to 12 uniquely named shots that each name examples of the issue", () => {
  const dir = scratch();
  const file = join(dir, "request.json");
  const refused = (shots, pattern) => {
    writeFileSync(file, JSON.stringify(shots));
    assert.throws(() => readShots(file, ["E1", "E2"]), pattern);
  };
  try {
    const good = [
      { name: "crater-wide", examples: ["E1"], eye: [0, 4, 22] },
      { name: "rim", examples: ["E1", "E2"] },
    ];
    writeFileSync(file, JSON.stringify(good));
    assert.deepEqual(readShots(file, ["E1", "E2"]), good);
    refused([], /1 to 12 shots/u);
    refused(Array.from({ length: 13 }, (_, index) => ({ name: `s${index}`, examples: ["E1"] })), /1 to 12 shots/u);
    refused([{ name: "Rim", examples: ["E1"] }], /unique lowercase name/u);
    refused([{ name: "../rim", examples: ["E1"] }], /unique lowercase name/u);
    refused([{ name: "rim", examples: ["E1"] }, { name: "rim", examples: ["E2"] }], /unique lowercase name/u);
    refused([{ name: "rim", examples: [] }], /must list the examples it shows/u);
    refused([{ name: "rim", examples: ["E3"] }], /must list the examples it shows, from E1, E2/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pairsOf compares each shot's before and after frames byte for byte", () => {
  const dir = scratch();
  const shots = [{ name: "same" }, { name: "moved" }, { name: "lost" }];
  try {
    for (const side of ["before", "after"]) {
      mkdirSync(join(dir, side));
      writeFileSync(join(dir, side, shotFile(0, "same")), pngFrame("frame a"));
      writeFileSync(join(dir, side, shotFile(1, "moved")), pngFrame(side === "before" ? "frame a" : "frame b"));
    }
    writeFileSync(join(dir, "before", shotFile(2, "lost")), pngFrame("frame a"));
    const pairs = pairsOf(dir, shots);
    assert.deepEqual(
      pairs.map(({ name, file, present, changed }) => [name, file, present, changed]),
      [
        ["same", "00-same.png", true, false],
        ["moved", "01-moved.png", true, true],
        ["lost", "02-lost.png", false, false],
      ],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const pairs = [
  { name: "wide", changed: true },
  { name: "still", changed: false },
];
const verdict = (id, value, shots = [], reason = "seen") => ({ id, verdict: value, shots, reason });

test("judge passes a feature only when the reviewer saw every example in a frame that changed", () => {
  const passed = judge({ kind: "feature", examples, verdicts: [verdict("E1", "shown", ["wide"]), verdict("E2", "shown", ["wide"])], pairs });
  assert.deepEqual([passed.passed, passed.problems], [true, []]);
  const missing = judge({ kind: "feature", examples, verdicts: [verdict("E1", "shown", ["wide"]), verdict("E2", "missing", [], "no emitters")], pairs });
  assert.deepEqual([missing.passed, missing.problems], [false, ["E2: no emitters"]]);
});

test("judge does not take the reviewer's word for a change the frames do not have", () => {
  const unchanged = judge({ kind: "feature", examples: examples.slice(0, 1), verdicts: [verdict("E1", "shown", ["still"])], pairs });
  assert.equal(unchanged.passed, false);
  assert.match(unchanged.problems[0], /the frames it cites are the same before and after/u);
  const uncited = judge({ kind: "feature", examples: examples.slice(0, 1), verdicts: [verdict("E1", "shown", ["nowhere"])], pairs });
  assert.match(uncited.problems[0], /cites no shot that was rendered/u);
  const silent = judge({ kind: "feature", examples, verdicts: [verdict("E1", "shown", ["wide"])], pairs });
  assert.match(silent.problems[0], /^E2: The reviewer gave this example no verdict/u);
  const odd = judge({ kind: "feature", examples: examples.slice(0, 1), verdicts: [verdict("E1", "maybe", ["wide"])], pairs });
  assert.equal(odd.results[0].verdict, "missing");
});

test("judge lets an example stay off screen only with a reason, and a feature still needs one example shown", () => {
  const logged = verdict("E2", "offscreen", [], "it is a line in the log");
  assert.equal(judge({ kind: "feature", examples, verdicts: [verdict("E1", "shown", ["wide"]), logged], pairs }).passed, true);
  const unexplained = judge({ kind: "feature", examples, verdicts: [verdict("E1", "shown", ["wide"]), verdict("E2", "offscreen", [], " ")], pairs });
  assert.match(unexplained.problems[0], /^E2: .*gave no reason/u);
  const allOff = [verdict("E1", "offscreen", [], "a sound"), logged];
  const feature = judge({ kind: "feature", examples, verdicts: allOff, pairs });
  assert.deepEqual([feature.passed, feature.problems], [false, ["a feature must show at least one example in the game, and the reviewer saw none on screen"]]);
  assert.equal(judge({ kind: "design", examples, verdicts: allOff, pairs }).passed, false);
  assert.equal(judge({ kind: "bug", examples, verdicts: allOff, pairs }).passed, true, "a bug fix may show nothing on screen");
});

test("commentOf tells the owner each verdict, the outcome and where the frames are", () => {
  const passed = judge({ kind: "feature", examples: examples.slice(0, 1), verdicts: [verdict("E1", "shown", ["wide"], "a | b\nc")], pairs });
  const text = commentOf({ verdict: passed, dir: "C:/runs/render/7", base: "aaaaaaaa1111", head: "bbbbbbbb2222", branch: "codex/7-crater" });
  assert.match(text, /^<!-- pbi-render passed -->\n## Render check\n/u);
  assert.match(text, /from the base \(aaaaaaaa\) and from `codex\/7-crater` \(bbbbbbbb\)/u);
  assert.match(text, /\| E1 \| shown \| wide \| a \/ b c \|/u);
  assert.match(text, /The render check passed/u);
  assert.match(text, /`C:\/runs\/render\/7`/u);
  const held = judge({ kind: "feature", examples: examples.slice(0, 1), verdicts: [verdict("E1", "missing", [], "flat ground")], pairs });
  const heldText = commentOf({ verdict: held, dir: "d", base: "a", head: "b", branch: "c" });
  assert.match(heldText, /\| E1 \| missing \| none \| flat ground \|/u);
  assert.match(heldText, /^<!-- pbi-render held -->\n/u);
  assert.match(heldText, /The render check held the build back: E1: flat ground\. The next build of this issue is the plain build/u);
});

const git = (cwd, args) => {
  const result = spawnSync("git", ["-c", "protocol.file.allow=always", ...args], { cwd, encoding: "utf8", windowsHide: true });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
};
const read = (file) => readFileSync(file, "utf8").trim();
const commitAll = (cwd, message) => {
  git(cwd, ["add", "-A"]);
  git(cwd, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", message]);
  return git(cwd, ["rev-parse", "HEAD"]);
};

// The base must render with the submodule commit it records, not the run's
// current one, and in a checkout of its own that the capture's import may
// write into without touching the run's submodule.
test("mountBase checks the base out with each submodule at the commit the base records, and unmountBase removes it all", () => {
  const dir = scratch();
  const assets = join(dir, "assets");
  const repo = join(dir, "repo");
  const baseDir = join(dir, "base");
  try {
    mkdirSync(assets);
    git(assets, ["init", "-q"]);
    writeFileSync(join(assets, "crater.txt"), "old crater\n");
    commitAll(assets, "old");
    mkdirSync(repo);
    git(repo, ["init", "-q"]);
    writeFileSync(join(repo, "game.txt"), "old game\n");
    git(repo, ["submodule", "add", "-q", assets, "Assets"]);
    const base = commitAll(repo, "base");
    writeFileSync(join(assets, "crater.txt"), "new crater\n");
    commitAll(assets, "new");
    git(join(repo, "Assets"), ["pull", "-q", "origin", "HEAD"]);
    writeFileSync(join(repo, "game.txt"), "new game\n");
    commitAll(repo, "branch");

    mountBase(repo, baseDir, base);
    assert.equal(read(join(baseDir, "game.txt")), "old game");
    assert.equal(read(join(baseDir, "Assets", "crater.txt")), "old crater");
    assert.equal(read(join(repo, "Assets", "crater.txt")), "new crater", "the run's submodule stays at its own commit");

    unmountBase(repo, baseDir);
    unmountBase(repo, baseDir);
    assert.equal(existsSync(baseDir), false);
    assert.equal(git(repo, ["worktree", "list"]).split("\n").length, 1);
    assert.equal(git(join(repo, "Assets"), ["worktree", "list"]).split("\n").length, 1);

    const left = join(dir, `${BASE_PREFIX}5-aaaaaaaa`);
    mountBase(repo, left, base);
    assert.deepEqual(sweepBases(repo).length, 1, "a base a crashed run left behind");
    assert.equal(existsSync(left), false);
    assert.equal(git(repo, ["worktree", "list"]).split("\n").length, 1);
    assert.equal(git(join(repo, "Assets"), ["worktree", "list"]).split("\n").length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Write-off's in-flight branches were cut before its capture tool landed, and
// a build may change any file on its branch, so the tool comes from the
// default branch.
test("mountTool checks the default branch out for its capture tool and refuses one without it", () => {
  const dir = scratch();
  const repo = join(dir, "repo");
  const toolDir = join(dir, `${BASE_PREFIX}5-tool`);
  try {
    mkdirSync(repo);
    git(repo, ["init", "-q", "-b", "main"]);
    writeFileSync(join(repo, "game.txt"), "game\n");
    const old = commitAll(repo, "before the tool");
    mkdirSync(join(repo, "tools"));
    writeFileSync(join(repo, "tools", "capture.mjs"), "// main's tool\n");
    commitAll(repo, "the tool");
    git(repo, ["switch", "-q", "-c", "codex/5-old", old]);

    mountTool(repo, toolDir, "main", "tools/capture.mjs");
    assert.equal(read(join(toolDir, "tools", "capture.mjs")), "// main's tool");
    assert.equal(existsSync(join(repo, "tools")), false, "the issue's branch keeps its own files");
    assert.equal(sweepBases(repo).length, 1, "a sweep removes a tool a crashed run left behind");
    assert.equal(existsSync(toolDir), false);

    assert.throws(() => mountTool(repo, toolDir, old, "tools/capture.mjs"), /has no tools\/capture\.mjs/u);
    unmountBase(repo, toolDir);
    assert.equal(git(repo, ["worktree", "list"]).split("\n").length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The owner's editor moved write-off to Godot 4.7.2 on 2026-12-05 while the
// gate still named 4.7.1, so each side now runs the engine its project pins.
test("engineOf runs each side with the engine its own project pins, and refuses one that is not installed", () => {
  const dir = scratch();
  try {
    const installed = join(dir, "godot-4.7.2.exe");
    writeFileSync(installed, "");
    const profile = { project: "Game.csproj", godot: (version) => join(dir, `godot-${version}.exe`) };
    const pin = (version) => writeFileSync(join(dir, "Game.csproj"), `<Project Sdk="Godot.NET.Sdk/${version}">\n</Project>\n`);
    assert.throws(() => engineOf(profile, dir), /pins no Godot\.NET\.Sdk version/u);
    pin("4.7.2");
    assert.equal(engineOf(profile, dir), installed);
    pin("4.7.1");
    assert.throws(() => engineOf(profile, dir), /pins Godot 4\.7\.1, which is not installed at /u);
    assert.match(RENDER_PROFILES[WRITE_OFF].godot("4.7.2"), /Godot_v4\.7\.2-stable_mono_win64_console\.exe$/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A repository with no render profile skips the gate before any read from
// GitHub, so a failing read can never block a build the gate does not cover.
test("render-cli start skips a repository with no render profile without reading the issue", () => {
  const dir = scratch();
  try {
    const cli = join(dirname(fileURLToPath(import.meta.url)), "render-cli.mjs");
    const args = [cli, "start", "--repository=o/r", "--issue=5", `--dir=${join(dir, "render")}`, `--repo=${dir}`];
    const env = { ...process.env, GH_TOKEN: "invalid", GH_HOST: "invalid.invalid" };
    const result = spawnSync(process.execPath, args, { encoding: "utf8", windowsHide: true, env });
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(output.outcome, "skip");
    assert.match(output.summary, /o\/r has no render profile/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

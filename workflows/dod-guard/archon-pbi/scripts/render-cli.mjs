// The script nodes of the render gate (render.mjs). Each prints JSON for its
// node's output_format, except capture, which the show session runs and
// reads:
//
//   - start decides whether the gate applies to the root. When it does, it
//     mounts the branch's base and the default branch's capture tool in
//     worktrees of their own and writes the examples for the two sessions to
//     read.
//   - capture renders the show session's shots from the base and from the
//     branch, and says which frames changed. It refuses, before it renders,
//     a shot that uses a key the default branch's capture tool does not know,
//     and keeps the refusal for the issue comment.
//   - finish checks the frames and the look session's verdict, comments the
//     result on the issue, and always removes the base's worktree.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ghJson } from "../../archon-shared/scripts/backlog.mjs";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { git, someOf } from "./build-start.mjs";
import { changedPaths } from "./checkout.mjs";
import { runProcess } from "./discoveries.mjs";
import { issueOf } from "./pbi-io.mjs";
import {
  BASE_PREFIX,
  brokenFrames,
  commentOf,
  engineOf,
  gateOf,
  judge,
  mountBase,
  mountTool,
  pairsOf,
  pngCount,
  problemsOf,
  readShots,
  RENDER_PROFILES,
  sweepBases,
  toolKeys,
  unmountBase,
} from "./render.mjs";
import { readRefusals, recordRefusals, refusalError, unknownKeys } from "./shot-refusal.mjs";
import { examplesFrom, examplesOf } from "./spec.mjs";

const statePath = (dir) => join(dir, "state.json");
const shotsPath = (dir) => join(dir, "shots.json");
const refusedPath = (dir) => join(dir, "refused.json");
const readState = (dir) => JSON.parse(readFileSync(statePath(dir), "utf8"));
const print = (outcome, blocked, unblocksWhen, summary = blocked) =>
  JSON.stringify({ outcome, blocked, unblocks_when: unblocksWhen, summary });

function defaultBranch(repository) {
  const args = ["repo", "view", repository, "--json", "defaultBranchRef"];
  return ghJson(runProcess, args, `${repository}'s default branch`).defaultBranchRef.name;
}

function namedExamples({ number, body, kind }) {
  const examples = examplesFrom(body).map(({ id, name }) => ({ id, name }));
  if (examples.length === 0) {
    throw new Error(`#${number} is a ${kind} with no example under ## Examples, so there is nothing to look for`);
  }
  return examples;
}

// Mounts the capture tool and the branch's base in their worktrees, and
// returns the shot keys the tool knows and the engine each side needs. It
// removes both worktrees when it cannot finish.
function mountSides({ repo, profile, ref, base, baseDir, toolDir }) {
  sweepBases(repo);
  try {
    mountTool(repo, toolDir, ref, profile.tool);
    const shotKeys = toolKeys(profile, toolDir, ref);
    mountBase(repo, baseDir, base);
    return { godot: { before: engineOf(profile, baseDir), after: engineOf(profile, repo) }, shotKeys };
  } catch (error) {
    unmountBase(repo, toolDir);
    unmountBase(repo, baseDir);
    throw error;
  }
}

// The base, the branch, the capture tool, the shot keys the tool knows and the
// examples the two sessions work from. The base and the tool are worktrees of
// their own, which finish removes.
function prepare({ repository, number, dir, repo, body, kind }) {
  const profile = RENDER_PROFILES[repository];
  const examples = namedExamples({ number, body, kind });
  const ref = `origin/${defaultBranch(repository)}`;
  const base = git(repo, ["merge-base", "HEAD", ref]);
  const baseDir = join(tmpdir(), `${BASE_PREFIX}${number}-${base.slice(0, 8)}`);
  const toolDir = join(tmpdir(), `${BASE_PREFIX}${number}-tool`);
  const { godot, shotKeys } = mountSides({ repo, profile, ref, base, baseDir, toolDir });
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const branch = git(repo, ["branch", "--show-current"]);
  const head = git(repo, ["rev-parse", "HEAD"]);
  const tool = join(toolDir, profile.tool);
  const checkout = { repo: resolve(repo), branch, base, head };
  const state = { issue: number, repository, kind, ...checkout, baseDir, toolDir, tool, godot, shotKeys, examples };
  writeFileSync(statePath(dir), `${JSON.stringify(state, null, 2)}\n`);
  writeFileSync(join(dir, "examples.md"), `${examplesOf(body)}\n`);
  return state;
}

function startCommand({ repository, issue, dir, repo }) {
  const number = issueOf(issue);
  if (!RENDER_PROFILES[repository]) {
    const why = `${repository} has no render profile`;
    return print("skip", "", "", `The render check does not apply to #${number}, because ${why}.`);
  }
  try {
    const view = ["issue", "view", String(number), "--repo", repository, "--json", "body"];
    const { body } = ghJson(runProcess, view, `#${number}`);
    const gate = gateOf(repository, body);
    if (!gate.apply) {
      return print("skip", "", "", `The render check does not apply to #${number}, because ${gate.reason}.`);
    }
    const state = prepare({ repository, number, dir, repo, body, kind: gate.kind });
    const ids = state.examples.map(({ id }) => id).join(", ");
    const commits = `${state.base.slice(0, 8)} and ${state.head.slice(0, 8)}`;
    return print("ready", "", "", `#${number} is a ${gate.kind}: the show session renders ${ids} from ${commits}.`);
  } catch (error) {
    return print(
      "blocked",
      `The render check could not start on #${number}: ${error.message}`,
      "Someone fixes what the message names, then the queue runs the build again.",
    );
  }
}

function renderSide(state, { side, project, dir }) {
  const args = [
    state.tool,
    `--godot=${state.godot[side]}`,
    `--project=${project}`,
    `--shots=${shotsPath(dir)}`,
    `--out=${join(dir, side)}`,
  ];
  const options = { cwd: state.toolDir, encoding: "utf8", windowsHide: true, maxBuffer: 1 << 26 };
  const result = spawnSync(process.execPath, args, options);
  if (result.status !== 0) {
    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim().slice(-1500);
    throw new Error(`rendering the ${side} frames failed (exit ${result.status}):\n${output}`);
  }
}

// Run by the show session. It prints plain text for the session to read and
// exits non-zero on a shots file it cannot use or a capture that failed.
function captureCommand({ dir, shots }) {
  const state = readState(dir);
  const head = git(state.repo, ["rev-parse", "HEAD"]);
  if (head !== state.head) {
    const moved = `the checkout moved from ${state.head.slice(0, 8)} to ${head.slice(0, 8)}`;
    throw new Error(`${moved}; the show session must not commit`);
  }
  const list = readShots(resolve(shots), state.examples.map(({ id }) => id));
  const refused = unknownKeys(list, state.shotKeys);
  if (refused.length > 0) {
    recordRefusals(refusedPath(dir), refused);
    throw new Error(refusalError(refused));
  }
  writeFileSync(shotsPath(dir), `${JSON.stringify(list, null, 2)}\n`);
  renderSide(state, { side: "before", project: state.baseDir, dir });
  renderSide(state, { side: "after", project: state.repo, dir });
  const pairs = pairsOf(dir, list);
  const broken = brokenFrames(pairs);
  if (broken) {
    throw new Error(broken);
  }
  const lines = pairs.map(
    (pair, index) =>
      `${pair.name} (${list[index].examples.join(", ")}): before ${pair.before}, after ${pair.after}, ` +
      (pair.changed ? "changed" : "unchanged"),
  );
  writeFileSync(join(dir, "frames.md"), `${lines.map((line) => `- ${line}`).join("\n")}\n`);
  return lines.join("\n");
}

function comment(state, text, dir) {
  const file = join(dir, "comment.md");
  writeFileSync(file, `${text}\n`);
  const args = ["issue", "comment", String(state.issue), "--repo", state.repository, "--body-file", file];
  const result = runProcess("gh", args);
  if (result.status === 0) {
    return ` The verdict is on #${state.issue}.`;
  }
  const [reason] = (result.stderr || result.stdout || "").trim().split("\n");
  return ` The verdict could not be posted on #${state.issue} (${reason}); it is in ${file}.`;
}

// How the show session left the checkout other than it found it, or "".
function checkoutMoved(state) {
  const dirty = changedPaths(state.repo);
  const head = git(state.repo, ["rev-parse", "HEAD"]);
  if (head === state.head && dirty.length === 0) {
    return "";
  }
  const what = dirty.length > 0 ? `left ${someOf(dirty)} in the checkout` : `moved the checkout to ${head.slice(0, 8)}`;
  return `The show session ${what}, but it may only render.`;
}

// Why the rendered frames cannot be judged, or "".
function framesProblem({ dir, shots, pairs }) {
  const broken = brokenFrames(pairs);
  if (broken) {
    return broken;
  }
  const absent = pairs.filter((pair) => !pair.present).map((pair) => pair.name);
  if (absent.length > 0 || pngCount(join(dir, "after")) !== shots.length) {
    return `The frames of ${absent.join(", ") || "some shots"} are missing.`;
  }
  return "";
}

function verdictFor(state, dir, look) {
  const moved = checkoutMoved(state);
  if (moved) {
    return { stop: moved };
  }
  if (!existsSync(shotsPath(dir))) {
    return { stop: "The show session never rendered any frames." };
  }
  const shots = JSON.parse(readFileSync(shotsPath(dir), "utf8"));
  const pairs = pairsOf(dir, shots);
  const problem = framesProblem({ dir, shots, pairs });
  if (problem) {
    return { stop: problem };
  }
  if (!Array.isArray(look?.examples)) {
    return { stop: "The look session ended without a verdict on the examples." };
  }
  return { verdict: judge({ kind: state.kind, examples: state.examples, verdicts: look.examples, pairs }) };
}

const AGAIN = "Someone fixes what the message names, then the queue runs the build again.";

// Comments the verdict on the issue and reports whether the frames passed.
function report(state, dir, verdict) {
  const { base, head, branch } = state;
  const refused = readRefusals(refusedPath(dir));
  const posted = comment(state, commentOf({ verdict, dir, base, head, branch, refused }), dir);
  if (!verdict.passed) {
    return print(
      "blocked",
      `#${state.issue}'s render check found what a player cannot see: ${problemsOf(verdict)}.${posted}`,
      "The build changes the game so that the rendered frames show each example, " +
        "or the owner changes the examples on the issue.",
    );
  }
  const shown = verdict.results.filter((result) => result.verdict === "shown").map((result) => result.id);
  const listed = shown.join(", ") || "no example, which a bug may do";
  return print("ready", "", "", `The rendered frames show ${listed}.${posted}`);
}

const notRendered = (show) =>
  print("blocked", show?.blocked || "The show session did not render the examples.", show?.unblocks_when || AGAIN);

function judgeSessions(state, dir, sessions) {
  const { show, look } = JSON.parse(readFileSync(sessions, "utf8") || "{}");
  if (show?.outcome !== "advanced") {
    return notRendered(show);
  }
  const { stop, verdict } = verdictFor(state, dir, look);
  if (stop) {
    return print("blocked", `#${state.issue}'s render check stopped: ${stop}`, AGAIN);
  }
  return report(state, dir, verdict);
}

// `sessions` names the file that holds the show and look sessions' output,
// which the finish node writes to the run's folder: a long output outgrows a
// Windows command line (32,767 characters).
function finishCommand({ dir, sessions }) {
  if (!existsSync(statePath(dir))) {
    return print("blocked", "The render check never started.", "The start step's message says what to fix.");
  }
  const state = readState(dir);
  try {
    return judgeSessions(state, dir, sessions);
  } catch (error) {
    return print("blocked", `#${state.issue}'s render check failed: ${error.message}`, AGAIN);
  } finally {
    unmountBase(state.repo, state.baseDir);
    unmountBase(state.repo, state.toolDir);
  }
}

runCli({
  url: import.meta.url,
  name: "render-cli.mjs",
  commands: {
    start: startCommand,
    capture: captureCommand,
    finish: finishCommand,
  },
});

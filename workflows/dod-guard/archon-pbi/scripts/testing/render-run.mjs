// The render finish tests' run: a repository with one commit, and the run
// folder the start step leaves for #7, with the node run on a sessions
// output. `renderFrames` adds the frames the show session renders.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  commitAll,
  git,
  initRepo,
} from "../../../archon-shared/scripts/testing.mjs";
import { shotFile } from "../render.mjs";
import { pngFrame } from "./frames.mjs";
import { artifacts, STEP } from "./long-output.mjs";
import { runNode, slash, spilled } from "./nodes.mjs";

export const EXAMPLE = { id: "E1", name: "A long verdict" };
export const SHOT = { name: "start", examples: ["E1"] };

// What the start step writes for #7, from the repository and the run's folder.
function stateOf(repo, dir) {
  return {
    issue: 7,
    repository: "o/r",
    kind: "feature",
    repo,
    branch: "codex/7-a-long-verdict",
    base: "b".repeat(40),
    head: git(repo, ["rev-parse", "HEAD"]),
    baseDir: join(dir, "base"),
    toolDir: join(dir, "tool"),
    examples: [EXAMPLE],
  };
}

// Runs the finish node on `sessions`, with `env` added, and returns the JSON
// it prints. The node's own text writes the sessions to a file first.
function finisher(dir, repo) {
  return (sessions, env = {}) => {
    const gated = JSON.stringify({ gate: "ready", ...sessions });
    const run = runNode({
      file: STEP,
      id: "render-finish",
      dir,
      cwd: repo,
      env,
      substitutions: {
        "$look-result.output": spilled(gated, join(dir, "sessions.txt")),
        "$pick.output.issue": "7",
      },
    });
    if (run.status !== 0) {
      throw new Error(run.stderr);
    }
    return JSON.parse(run.stdout);
  };
}

// `folder` is the render folder as the node names it to the script, with
// forward slashes, which the verdict comment quotes.
export function renderRun(t) {
  const repo = initRepo(t, "node-render-");
  writeFileSync(join(repo, "a.txt"), "one\n");
  commitAll(repo);
  const dir = artifacts(t, "pbi/render/7");
  const folder = `${slash(dir)}/pbi/render/7`;
  const state = stateOf(repo, dir);
  writeFileSync(join(folder, "state.json"), JSON.stringify(state));
  return { folder, state, finish: finisher(dir, repo) };
}

// The frames of the one shot, which differ before and after.
export function renderFrames(folder) {
  writeFileSync(join(folder, "shots.json"), JSON.stringify([SHOT]));
  for (const side of ["before", "after"]) {
    mkdirSync(join(folder, side), { recursive: true });
    writeFileSync(join(folder, side, shotFile(0, SHOT.name)), pngFrame(side));
  }
}

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "../../../archon-shared/scripts/testing.mjs";
import { verifyBeforePush } from "../pack-candidate.mjs";
import { withTree } from "../pack-candidate-tools.mjs";
import { issueBranch } from "./origin.mjs";

const BRANCH = "codex/3-pack-change";
export function fixture(t) {
  const { repo, origin } = issueBranch(t, BRANCH);
  const scanner = git(repo, ["rev-parse", "HEAD"]);
  const ci = [
    "repository: TychoHenzen/dod-guard",
    `ref: ${scanner}`,
    "go install github.com/packwiz/packwiz@0123456789ab",
  ].join("\n") + "\n";
  git(repo, ["remote", "set-url", "origin", "https://github.com/TychoHenzen/odd-assembly.git"]);
  mkdirSync(join(repo, ".github", "workflows"), { recursive: true });
  writeFileSync(join(repo, ".github", "workflows", "ci.yml"), ci);
  git(repo, ["add", ".github"]);
  git(repo, ["commit", "-qm", "Use pinned CI"]);
  const base = git(repo, ["rev-parse", "HEAD"]);
  writeFileSync(join(repo, "index.toml"), "tracked\n");
  git(repo, ["add", "index.toml"]);
  git(repo, ["commit", "-qm", "Commit refreshed index"]);
  const head = git(repo, ["rev-parse", "HEAD"]);
  return { repo, origin, base, head, env: { ARCHON_QUALITY_GUARD_REPO: repo } };
}

export function check(run, actions = {}, live = () => run.base) {
  const seen = [];
  const tools = {
    tree: withTree,
    packwiz: () => "fake-packwiz",
    version: (_tree, pin) => assert.equal(pin, "0123456789ab"),
    run(tree, binary, args) {
      assert.equal(git(tree, ["rev-parse", "HEAD"]), run.head);
      assert.equal(readFileSync(join(tree, "index.toml"), "utf8"), "tracked\n");
      if (binary === "fake-packwiz") {
        assert.deepEqual(args, ["refresh"]);
        seen.push("refresh");
        actions.refresh?.(tree);
        return;
      }
      assert.equal(args[1], `--base=${run.base}`);
      assert.deepEqual(seen, ["refresh"]);
      seen.push("quality");
      actions.quality?.(tree);
    },
  };
  return {
    seen, deps: { env: run.env, liveHead: live, tools },
    call: () => verifyBeforePush(run.repo, { head: run.head, target: BRANCH },
      { env: run.env, liveHead: live, tools }),
  };
}

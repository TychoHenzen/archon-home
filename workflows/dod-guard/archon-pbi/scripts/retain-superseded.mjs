// Explicitly retain a terminal superseded agent checkout at the same HEAD.
// This helper does not change picker safety, cancel/resume runs or start workers.
import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { planRetention, validateRequest, verifyAuthority, verifyRetained } from "./retention-contract.mjs";
import { readRetention } from "./retention-read.mjs";
import { preserve } from "./retention-preserve.mjs";
import { git, text } from "./retention-git.mjs";
import { worktreeBranches } from "./worktrees.mjs";

export function previewRetention(root, request, read = readRetention) {
  validateRequest(request);
  return planRetention(request, read(root, request));
}

function saveResult(dir, data) {
  writeFileSync(join(dir, "after.json"), `${JSON.stringify(data, null, 2)}\n`, { flag: "wx" });
}

const defaults = {
  read: readRetention, preserve, switch: git, save: saveResult,
  held: (root) => worktreeBranches(text(root, ["worktree", "list", "--porcelain"])),
  ref: (root, name) => text(root, ["rev-parse", `refs/heads/${name}`]),
};

function verifyReleasedRefs({ root, checkout, branch }, tools) {
  const held = tools.held(root);
  if (held.has(checkout.branch) || !held.has(branch)) throw new Error("delivery branch release could not be verified");
  if (tools.ref(root, checkout.branch) !== checkout.head) {
    throw new Error("delivery branch ref changed after retention");
  }
}

function verifyRelease({ root, request, checkout, branch }, tools) {
  const after = tools.read(root, request);
  verifyRetained(checkout, after.checkout, branch);
  if (after.pull.head !== request.head || after.pull.remoteHead !== request.head) {
    throw new Error("replacement head changed after retention; stop without fallback");
  }
  verifyReleasedRefs({ root, checkout, branch }, tools);
  return after.checkout;
}
export function applyRetention(root, request, { authoritySha, evidenceDir, deps = {} }) {
  const tools = { ...defaults, ...deps };
  const preview = previewRetention(root, request, tools.read);
  verifyAuthority(preview, authoritySha);
  const dest = tools.preserve(root, evidenceDir, preview);
  verifyAuthority(previewRetention(root, request, tools.read), authoritySha);
  const { checkout, branch } = preview.plan;
  tools.switch(checkout.path, [
    "-c", `core.hooksPath=${dest}`, "switch", "--no-track", "--no-overwrite-ignore", "-c", branch,
  ]);
  const retained = verifyRelease({ root, request, checkout, branch }, tools);
  const result = { authoritySha, branch, checkout: retained, replacementHead: request.head };
  tools.save(dest, result);
  return result;
}
function requestOf(args) {
  return { intent: args.intent, repository: args.repository, owner: args.owner, issue: Number(args.issue),
    pull: Number(args.pull), head: args.head };
}

runCli({
  url: import.meta.url, name: "retain-superseded.mjs",
  required: ["repo", "repository", "owner", "issue", "pull", "head", "intent"],
  commands: {
    preview: (args) => JSON.stringify(previewRetention(realpathSync(args.repo), requestOf(args))),
    retain: (args) => {
      if (!args["evidence-dir"] || !args["authority-sha"]) {
        throw new Error("explicit approved preview and private evidence directory are required");
      }
      return JSON.stringify(applyRetention(realpathSync(args.repo), requestOf(args), {
        authoritySha: args["authority-sha"], evidenceDir: args["evidence-dir"],
      }));
    },
  },
});

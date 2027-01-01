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

export function applyRetention(root, request, { authoritySha, evidenceDir }, deps = {}) {
  const read = deps.read ?? readRetention;
  const preview = previewRetention(root, request, read);
  verifyAuthority(preview, authoritySha);
  const dest = (deps.preserve ?? preserve)(root, evidenceDir, preview);
  verifyAuthority(previewRetention(root, request, read), authoritySha);
  const { checkout, branch } = preview.plan;
  (deps.switch ?? git)(checkout.path, ["switch", "--no-track", "--no-overwrite-ignore", "-c", branch]);
  const after = read(root, request);
  verifyRetained(checkout, after.checkout, branch);
  if (after.pull.head !== request.head || after.pull.remoteHead !== request.head) {
    throw new Error("replacement head changed after retention; stop without fallback");
  }
  const held = (deps.held ?? (() => worktreeBranches(text(root, ["worktree", "list", "--porcelain"]))))();
  if (held.has(checkout.branch) || !held.has(branch)) throw new Error("delivery branch release could not be verified");
  const ref = deps.ref ?? ((name) => text(root, ["rev-parse", `refs/heads/${name}`]));
  if (ref(checkout.branch) !== checkout.head) throw new Error("delivery branch ref changed after retention");
  const result = { authoritySha, branch, checkout: after.checkout, replacementHead: after.pull.head };
  (deps.save ?? ((dir, data) => writeFileSync(join(dir, "after.json"), `${JSON.stringify(data, null, 2)}\n`, { flag: "wx" })))(dest, result);
  return result;
}

function requestOf(args) {
  return { intent: args.intent, repository: args.repository, owner: args.owner, issue: Number(args.issue),
    pull: Number(args.pull), head: args.head };
}

runCli({ url: import.meta.url, name: "retain-superseded.mjs", required: ["repo", "repository", "owner", "issue", "pull", "head", "intent"],
  commands: {
    preview: (args) => JSON.stringify(previewRetention(realpathSync(args.repo), requestOf(args))),
    retain: (args) => {
      if (!args["evidence-dir"] || !args["authority-sha"]) throw new Error("explicit approved preview and private evidence directory are required");
      return JSON.stringify(applyRetention(realpathSync(args.repo), requestOf(args), {
        authoritySha: args["authority-sha"], evidenceDir: args["evidence-dir"],
      }));
    },
  },
});

import { git } from "./refs.mjs";

export const TRUSTED_FILES = [
  ".github/workflows/ci.yml", ".quality-guard.json", ".packwizignore", ".gitattributes",
  "scripts/common.ps1", "scripts/test-server.ps1",
];

export function requireTrustedConfig(repo, head, base) {
  const changed = git(repo, ["diff", "--name-only", base, head, "--", ...TRUSTED_FILES]);
  if (changed) throw new Error(`Odd Assembly candidate changes pre-publish CI/config:\n${changed}\n` +
    "Review and land validation-policy changes independently before trusting them for publication.");
  if (/^160000 /mu.test(git(repo, ["ls-tree", "-r", head]))) {
    throw new Error("Odd Assembly pre-publish does not allow submodule publication");
  }
}

export function currentMain(repo) {
  const rows = git(repo, ["ls-remote", "--symref", "origin", "HEAD", "refs/heads/main"]);
  const head = rows.match(/^([a-f0-9]{40})\s+HEAD$/mu)?.[1];
  const main = rows.match(/^([a-f0-9]{40})\s+refs\/heads\/main$/mu)?.[1];
  if (!/^ref:\s+refs\/heads\/main\s+HEAD$/mu.test(rows) || !head || main !== head) {
    throw new Error("Cannot verify that origin HEAD and the protected main ref agree");
  }
  return head;
}

export function requireBase(repo, { base, head, recordedBase }) {
  if (recordedBase && base !== recordedBase) {
    throw new Error(`Odd Assembly protected base moved from ${recordedBase} to ${base}`);
  }
  try {
    git(repo, ["merge-base", "--is-ancestor", base, head]);
  } catch {
    throw new Error(`Odd Assembly candidate ${head} does not contain current protected base ${base}. ` +
      "Fetch and merge the base, refresh Packwiz, commit the resulting tree and verify again.");
  }
}

export function assertLocalSource(repo, { sourceRef, sourceTip }) {
  if (sourceRef && git(repo, ["rev-parse", sourceRef]) !== sourceTip) {
    throw new Error("Odd Assembly local source moved since validation; no push made");
  }
}

export function assertRemoteHead(repo, { trustedHead, target }, readHead = (name) =>
  git(repo, ["ls-remote", "origin", `refs/heads/${name}`]).split(/\s+/u)[0]) {
  if (!trustedHead) return;
  if (readHead(target) !== trustedHead) {
    throw new Error("Odd Assembly remote pull-request head moved; no push made");
  }
}

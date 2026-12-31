// The issue's codex/ branch at a spec build's start (build-start.mjs): its
// name, and the switch onto it. A stopped run's branch is resumed, never
// recreated, so a second run goes on from the commits the first one pushed.
import { installArtGuard } from "../../archon-shared/scripts/art-hook.mjs";
import { syncSubmodules } from "../../archon-shared/scripts/submodules.mjs";
import { installAfterMove } from "./deps.mjs";
import { clearLeftoverLock, withNote } from "./index-lock.mjs";
import { undoKept } from "./kept-undo.mjs";
import { publishBranch, publishNote } from "./publish.mjs";
import { localQualityRepair, qualityRepairNote } from "./pack-quality-failure.mjs";
import { git } from "./refs.mjs";

// codex/<n>-<slug>, as next-ticket's "Prepare and start" names a branch: under
// 64 characters, the slug lowercase ASCII from the title.
export function branchName(issue, title) {
  const prefix = `codex/${issue}-`;
  const slug = String(title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  const room = 63 - prefix.length;
  return `${prefix}${slug.slice(0, room).replace(/-+$/u, "") || "spec"}`;
}

// A clean verified rejection stays on its exact local branch for repair.
// Do not reset it or publish it before the pinned gate passes.
function retainPlainBranch(repo, { branch, issue, keep, failure }, deps) {
  if (!keep || !(deps.repair ?? localQualityRepair)(repo, { branch, issue, failure })) throw failure;
  git(repo, ["switch", "-q", branch]);
  if (git(repo, ["rev-parse", "HEAD"]) !== failure.head) throw failure;
  return { sent: qualityRepairNote(failure), retained: true };
}

// Ordinary resume publishes recoverable commits, then starts at origin.
function placePlainBranch(repo, { branch, issue, keep }, deps) {
  try {
    const published = keep ? (deps.publish ?? publishBranch)(repo, { branch, issue }) : null;
    git(repo, ["switch", "-q", "-C", branch, `origin/${branch}`]);
    const sent = published ? publishNote(published, git(repo, ["rev-parse", "HEAD"])) : "";
    return { sent, retained: false };
  } catch (failure) {
    return retainPlainBranch(repo, { branch, issue, keep, failure }, deps);
  }
}

export function resumeBranch(repo, options, deps = {}) {
  const { branch, issue } = options;
  const { sent, retained } = placePlainBranch(repo, options, deps);
  return withNote(sent, () => {
    syncSubmodules(repo);
    const undone = retained ? { undone: false, note: "" } : undoKept(repo, { branch, issue });
    // An undo has installed what it left, and its note says how that went.
    const installed = undone.undone ? "" : installAfterMove({ repo });
    return [sent, undone.note, installed].filter(Boolean).join(" ");
  });
}

// The checkout put on the issue's branch, which is made from `base` when
// origin holds none. Returns `{ branch, resumed }`, the switch's note.
function switchToIssue(repo, { number, title, keep, base }) {
  git(repo, ["fetch", "-q", "origin"]);
  const heads = git(repo, ["ls-remote", "--heads", "origin", `codex/${number}-*`])
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => line.split("\t")[1].replace("refs/heads/", ""));
  if (heads.length > 1) {
    throw new Error(`#${number} has several branches on origin: ${heads.join(", ")}`);
  }
  if (heads.length === 1) {
    return { branch: heads[0], resumed: resumeBranch(repo, { branch: heads[0], issue: number, keep }) };
  }
  const branch = branchName(number, title);
  git(repo, ["switch", "-q", "-c", branch, `origin/${base}`]);
  syncSubmodules(repo);
  git(repo, ["push", "-q", "-u", "origin", branch]);
  // After the push, so a stopped install leaves a branch a rerun resumes.
  return { branch, resumed: installAfterMove({ repo }) };
}

// Returns `{ branch, base, note }`, where `note` names the leftover lock file
// it removed (index-lock.mjs) and then says what resumeBranch did and whether
// the install failed, or is "".
// `base` is the default branch. An error after the removal names the file too.
export function branchFor(repo, { number, title, keep, base }) {
  const lock = clearLeftoverLock(repo);
  const { branch, resumed } = withNote(lock, () => switchToIssue(repo, { number, title, keep, base }));
  // The session's own `git push` carries new submodule commits along (#254).
  const guard = withNote([lock, resumed].filter(Boolean).join(" "), () => installArtGuard(repo));
  return { branch, base, note: [lock, resumed, guard].filter(Boolean).join(" ") };
}

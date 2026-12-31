import { localCandidates } from "./conflict-candidates.mjs";
import {
  dodGuardRepo, packwizPath, runTool, verifyPackwiz, withTree,
} from "./pack-candidate-tools.mjs";
import { CandidateQualityFailure, verifyQuality } from "./pack-quality-failure.mjs";
import { guardedIdentity, sameIdentity } from "./pack-identity.mjs";
import {
  assertLocalSource, assertRemoteHead, currentMain, requireBase, requireTrustedConfig,
} from "./pack-provenance.mjs";
import { commitOf, git, pushPrepared } from "./refs.mjs";

const QUALITY_PIN =
  /repository:\s*TychoHenzen\/dod-guard\s+ref:\s*([a-f0-9]{40})/u;
const PACKWIZ_PIN = /go install github\.com\/packwiz\/packwiz@([a-f0-9]{12,40})(?:\s|$)/u;

function pins(repo, base) {
  const ci = git(repo, ["show", `${base}:.github/workflows/ci.yml`]);
  const quality = ci.match(QUALITY_PIN)?.[1];
  const packwiz = ci.match(PACKWIZ_PIN)?.[1];
  if (!quality || !packwiz) throw new Error("Cannot identify the exact Odd Assembly CI tool pins");
  return { quality, packwiz };
}

function requireUntouched(tree) {
  const paths = git(tree, ["status", "--porcelain", "--untracked-files=normal"]);
  if (paths) throw new Error(`Packwiz refresh changes the committed tree:\n${paths}\n` +
    "Refresh the pack index after the last source change, commit it, and verify the new head.");
}

function verify({ repo, head, base, qualityRepo, tools }) {
  const pin = pins(repo, base);
  if (commitOf(qualityRepo, pin.quality) !== pin.quality) {
    throw new Error(`Missing exact quality-guard commit ${pin.quality} in ${qualityRepo}; ` +
      "fetch the CI pin there before retrying. Do not substitute another scanner revision.");
  }
  return tools.tree(repo, head, tree => {
    const binary = tools.packwiz();
    tools.version(tree, pin.packwiz, binary);
    tools.run(tree, binary, ["refresh"]);
    requireUntouched(tree);
    tools.tree(qualityRepo, pin.quality, scanner =>
      verifyQuality({ tree, scanner, base, tools }));
    requireUntouched(tree);
    return { base, head };
  });
}

function beforeWrite(repo, selection, state) {
  sameIdentity(repo, selection, state.identity);
  assertRemoteHead(repo, selection, state.readRemoteHead);
  if (state.liveHead(repo) !== state.base) {
    throw new Error("Odd Assembly protected base moved during verification; no push made");
  }
  assertLocalSource(repo, selection);
}

export function verifyBeforePush(repo, selection, deps = {}) {
  const identity = guardedIdentity(repo, selection);
  if (!identity) return;
  const liveHead = deps.liveHead ?? currentMain;
  const base = liveHead(repo);
  requireBase(repo, { ...selection, base });
  requireTrustedConfig(repo, selection.head, base);
  const tools = deps.tools ?? {
    tree: withTree, packwiz: packwizPath, version: verifyPackwiz, run: runTool,
  };
  const qualityRepo = dodGuardRepo(deps.env);
  const confirm = () => beforeWrite(repo, selection, {
    base, identity, liveHead, readRemoteHead: deps.remoteHead,
  });
  let result;
  try {
    result = verify({ repo, head: selection.head, base, qualityRepo, tools });
  } catch (error) {
    if (!(error instanceof CandidateQualityFailure)) throw error;
    confirm();
    throw new CandidateQualityFailure(error, {
      head: selection.head, base, branch: selection.target, remote: selection.trustedHead,
    });
  }
  confirm();
  return { ...result, confirm };
}

export function pushChecked(repo, selection, deps = {}) {
  const issue = /^codex\/(\d+)-/u.exec(selection.target)?.[1];
  const confirm = () => {
    if (issue && localCandidates(repo, issue).length) {
      throw new Error("Unreconciled conflict candidates require the triage publisher; no push made");
    }
  };
  confirm();
  const checked = verifyBeforePush(repo, selection, deps);
  const push = deps.push ?? pushPrepared;
  push(repo, { sha: selection.head, target: selection.target, confirm() { checked?.confirm(); confirm(); } });
  return checked;
}

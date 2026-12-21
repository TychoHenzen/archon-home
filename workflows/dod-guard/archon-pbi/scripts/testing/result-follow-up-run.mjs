// How the follow-up tests start the move: `file` as refinement does it, and
// `move` as the submit step does it, with the pull request open.
import { importDodGuard } from "../../../archon-shared/scripts/dod-guard.mjs";
import { scratch } from "../../../archon-shared/scripts/testing.mjs";
import { fileFollowUp } from "../result-follow-up-move.mjs";
import { COMMAND, ISSUE, PULL, REPOSITORY, WHAT, WORDS } from "./result-follow-up-bodies.mjs";

const { acceptanceCriteria } = await importDodGuard("lib", "acceptance-criteria.mjs");

const SPEC = { what: WHAT, command: COMMAND, words: WORDS };

export function file(t, gh, extra = {}) {
  const request = { repository: REPOSITORY, issue: ISSUE, ...SPEC, take: false };
  return fileFollowUp(gh.run, { ...request, scratch: scratch(t, "pbi-rfu-"), ...extra });
}

export const move = (t, gh, extra = {}) => file(t, gh, { take: true, pull: PULL, ...extra });

// The acceptance items of a body, and their texts, as dod-guard's merge check reads them.
export const criteria = acceptanceCriteria;

export const texts = (body) => criteria(body).map((item) => item.text);

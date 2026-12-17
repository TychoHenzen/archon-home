// The texts of a follow-up issue that holds a result only the merged code can
// show (#163): its Measured line, title and body, and the bullet that its
// issue's `## Out of scope` gets. result-follow-up.mjs reads the shape back,
// and a body is read back through it before it is returned, so a follow-up
// that the follow-up queue could not read is never filed.
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { followUpOf } from "./result-follow-up.mjs";

const { requireCap } = await importDodGuard("lib", "github-text.mjs");

// A comment holds 3000 characters, and it quotes the words.
const WORDS_LIMIT = 1200;
const TITLE_SHOWN = 100;

export const normalized = (text) => String(text ?? "").replace(/\s+/gu, " ").trim();

function onePart(name, value) {
  const text = String(value ?? "").trim();
  const problems = [
    [text === "", "is empty"],
    [/[\r\n]/u.test(text), "spans more than one line: put it on one line, keeping the owner's words"],
    [text.includes("`"), "holds a backtick, which the follow-up queue would read as a second command"],
  ];
  const found = problems.find(([wrong]) => wrong);
  if (found) {
    throw new Error(`the follow-up's ${name} ${found[1]}`);
  }
  return text;
}

// The follow-up's Measured line, in the form refine-spec.md gives every
// Measured line: what is measured, the one command that prints it, and the
// owner's bound word for word.
export function measuredLine({ what, command, words }) {
  const parts = { what: onePart("what", what), command: onePart("command", command), words: onePart("words", words) };
  if (parts.words.length > WORDS_LIMIT) {
    const length = `${parts.words.length} characters, over the ${WORDS_LIMIT}`;
    throw new Error(`the follow-up's words are ${length} a comment can quote`);
  }
  return `Measured: ${parts.what}, by \`${parts.command}\`: ${parts.words}`;
}

const clip = (text, shown) => (text.length > shown ? `${text.slice(0, shown - 3)}...` : text);

export const followUpTitle = ({ issue, what }) => `Follow-up of #${issue}: ${clip(normalized(what), TITLE_SHOWN)}`;

const leadOf = (issue) =>
  `Follow-up of #${issue}: the result below can only be shown once the merged fix runs in normal use, so the pull ` +
  `request of #${issue} cannot show it before the merge. #${issue} moved it here word for word.`;

const noteOf = (issue) =>
  `- This issue changes no code. No queue refines or builds it. Once #${issue} has closed, the follow-up queue runs ` +
  "the command on the line, closes this issue when the output shows the result, and asks the owner when it does not.";

// The body of a follow-up in the shape of archon-home #121, which the owner
// filed by hand for #89, and ending in `mark`, the line by which a rerun finds
// the follow-up (result-follow-up-mark.mjs). A body that does not read back
// as a follow-up of `issue` with this very line throws instead of being filed.
export function followUpBody({ issue, line, mark }) {
  const criteria = ["## Acceptance criteria", "", `- [ ] ${line}`];
  const lines = [leadOf(issue), "", ...criteria, "", "## Notes", "", noteOf(issue), "", mark];
  const body = lines.join("\n");
  const read = followUpOf(body);
  if (read?.line !== line || read.follows.number !== issue || read.follows.repository !== null) {
    throw new Error(`the follow-up body for #${issue} does not read as a follow-up, so no queue would check it`);
  }
  return requireCap("issueBody", body, "the follow-up's body");
}

// The bullet that the issue's `## Out of scope` list gets: the result, and
// the follow-up that owns it.
export const outOfScopeLine = ({ issue, number, what }) =>
  `- ${normalized(what)}: owned by follow-up #${number}, which changes no code and waits for #${issue} to close.`;

// A follow-up issue holds one result that only a merged fix can show, such as
// "the next daily review over an evening with several working runs shows no
// pick timeouts" (archon-home #121, which follows #89). It changes no code, so
// no queue refines or builds it: pbi-follow-up-queue runs its command each
// day once the issue it follows has closed, and closes it or asks the owner
// (#162, the owner's answer on #145).
//
// An issue is a follow-up when its body does what #121's does:
//
// - a line that starts "Follow-up of #89" (or "Follow-up of owner/name#89"),
//   which names the issue it follows;
// - the words "changes no code";
// - exactly one checklist line that starts "Measured:" and holds exactly one
//   `command` in backticks, which the queue runs.
//
// A body that lacks any of the three is an ordinary issue. This module loads
// nothing from dod-guard, so route.mjs, queue.mjs and the follow-up queue's
// report may all import it.
const FOLLOWS = /^[ \t]*follow-up of (?:([\w.-]+\/[\w.-]+))?#(\d+)\b/imu;
const NO_CODE = /\bchanges no code\b/iu;
const MEASURED = /^[ \t]*[-*][ \t]*\[[ xX]\][ \t]*(Measured:.*)$/gmu;
const COMMAND = /`([^`\r\n]+)`/gu;

// The issue a follow-up names, as the reference a person writes: "#89" in the
// follow-up's own repository, or "owner/name#89" in another.
export const referenceOf = ({ repository, number }) => `${repository ?? ""}#${number}`;

// What the body's follow-up says, or null when the body is no follow-up:
// `follows` is { repository, number } with a null repository for the
// follow-up's own, `line` the Measured line without its checkbox, and
// `command` the one command in it.
export function followUpOf(body) {
  const text = String(body ?? "").replaceAll("\r\n", "\n");
  const follows = FOLLOWS.exec(text);
  if (follows === null || !NO_CODE.test(text)) {
    return null;
  }
  const lines = [...text.matchAll(MEASURED)].map(([, line]) => line.trim());
  if (lines.length !== 1) {
    return null;
  }
  const commands = [...lines[0].matchAll(COMMAND)].map(([, command]) => command.trim());
  if (commands.length !== 1 || commands[0] === "") {
    return null;
  }
  const names = { repository: follows[1] ?? null, number: Number(follows[2]) };
  return { follows: names, line: lines[0], command: commands[0] };
}

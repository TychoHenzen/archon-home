// The text of a pbi command or workflow file as a session reads it, for the
// tests that hold a command to what it must tell a session.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PACK = fileURLToPath(new URL("../../../", import.meta.url));

export const REFINE = "archon-pbi-step/commands/refine-spec.md";
export const SUBMIT = "archon-pbi-step/commands/submit.md";
export const IMPLEMENT = "archon-pbi-step/commands/implement.md";
export const REFINE_SECTION = "A result only the merged code can show";
export const SUBMIT_SECTION = "A `Measured:` line only the merged code can show";

// A path under the pack, with LF line endings.
export const read = (path) => readFileSync(`${PACK}${path}`, "utf8").replaceAll("\r\n", "\n");

const GUIDANCE = /\$PACK_DIR\/(archon-pbi-step\/guidance\/[\w-]+\.md)/gu;

// The guidance files a command tells its session to read, as paths under the
// pack. A long command keeps the parts only some issues need in files of
// their own, which the session reads when such a part applies.
export const guidanceOf = (path) => [...new Set([...read(path).matchAll(GUIDANCE)].map((match) => match[1]))];

// Everything a session of the command at `path` reads: the command, then
// each guidance file it names.
export const stageText = (path) => [path, ...guidanceOf(path)].map(read).join("\n");

// A command and its guidance with the line breaks folded to single spaces.
export const folded = (path) => stageText(path).replace(/\s+/gu, " ");

// Throws naming the first phrase that `text` (a folded command or section)
// does not hold.
export function mentions(text, phrases) {
  const missing = phrases.find((phrase) => !text.includes(phrase));
  if (missing !== undefined) {
    throw new Error(`the command does not say: ${missing}`);
  }
}

// The section of a command or of its guidance from its `## <heading>` line
// to the next one, folded. A command with no such section throws.
export function section(path, heading) {
  const text = `\n${stageText(path)}`;
  const start = text.indexOf(`\n## ${heading}\n`);
  if (start === -1) {
    throw new Error(`${path} has no section "${heading}"`);
  }
  const rest = text.slice(start + 1);
  const end = rest.indexOf("\n## ", 1);
  return (end === -1 ? rest : rest.slice(0, end)).replace(/\s+/gu, " ");
}

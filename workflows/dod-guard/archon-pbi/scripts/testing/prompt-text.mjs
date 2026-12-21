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

// A path under the pack with its line breaks folded to single spaces.
export const folded = (path) => read(path).replace(/\s+/gu, " ");

// Throws naming the first phrase that `text` (a folded command or section)
// does not hold.
export function mentions(text, phrases) {
  const missing = phrases.find((phrase) => !text.includes(phrase));
  if (missing !== undefined) {
    throw new Error(`the command does not say: ${missing}`);
  }
}

// The section of a command from its `## <heading>` line to the next one,
// folded. A command with no such section throws.
export function section(path, heading) {
  const text = read(path);
  const start = text.indexOf(`\n## ${heading}\n`);
  if (start === -1) {
    throw new Error(`${path} has no section "${heading}"`);
  }
  const rest = text.slice(start + 1);
  const end = rest.indexOf("\n## ", 1);
  return (end === -1 ? rest : rest.slice(0, end)).replace(/\s+/gu, " ");
}

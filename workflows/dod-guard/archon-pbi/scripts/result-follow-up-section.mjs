// The `## Out of scope` list of an issue body, which names the follow-up that
// owns a result (#163). The body keeps its own line endings.
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";

const { markedLines, sectionBounds } = await importDodGuard("lib", "acceptance-criteria.mjs");

export const endingOf = (body) => (String(body ?? "").includes("\r\n") ? "\r\n" : "\n");

function appended(lines, bounds, bullet) {
  let at = bounds.end;
  while (at > bounds.start + 1 && lines[at - 1].trim() === "") {
    at -= 1;
  }
  return lines.toSpliced(at, 0, bullet);
}

function newSection(lines, notes, bullet) {
  if (notes !== null) {
    return lines.toSpliced(notes.start, 0, "## Out of scope", "", bullet, "");
  }
  const filled = lines.findLastIndex((line) => line.trim() !== "") + 1;
  return [...lines.slice(0, filled), "", "## Out of scope", "", bullet];
}

// The body with `bullet` last in its `## Out of scope` list. A body with no
// such section gets one, before `## Implementation notes` when it has that
// section, as the refine command's layout puts it, and else at the end.
export function withOutOfScope(body, bullet) {
  const rows = markedLines(body);
  const lines = rows.map((row) => row.text);
  const bounds = sectionBounds(rows, "Out of scope");
  const notes = sectionBounds(rows, "Implementation notes");
  const next = bounds === null ? newSection(lines, notes, bullet) : appended(lines, bounds, bullet);
  return next.join(endingOf(body));
}

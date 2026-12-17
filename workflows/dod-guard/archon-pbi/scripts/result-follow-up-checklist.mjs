// Edits to the checklist of an issue or a pull request body when a result
// leaves for a follow-up (#163). The items are the ones dod-guard's merge
// check reads, because they come from its own parser, so the line that
// leaves is the line that check would have refused.
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { normalized } from "./result-follow-up-text.mjs";

const { acceptanceCriteria, markedLines, sectionBounds } = await importDodGuard("lib", "acceptance-criteria.mjs");

const CHECKBOX = /^\s*- \[[ xX]\]/u;

const endingOf = (body) => (String(body ?? "").includes("\r\n") ? "\r\n" : "\n");

// The indices of the unfenced checkbox lines under `## Acceptance criteria`,
// in order: one per item that acceptanceCriteria returns.
function firstLines(rows) {
  const bounds = sectionBounds(rows, "Acceptance criteria");
  if (bounds === null) {
    return [];
  }
  const inSection = rows.map((row, at) => ({ row, at })).slice(bounds.start + 1, bounds.end);
  return inSection.filter(({ row }) => !row.fenced && CHECKBOX.test(row.text)).map(({ at }) => at);
}

// The lines of one item: its first line, and the lines up to the last of its
// `continued` wrapped lines, which acceptanceCriteria joined to the item. A
// fenced line is no part of an item, and a blank line is not counted.
function extentOf(rows, first, continued) {
  const at = [first];
  let left = continued;
  for (let next = first + 1; left > 0; next += 1) {
    if (!rows[next].fenced) {
      at.push(next);
      left -= rows[next].text.trim() === "" ? 0 : 1;
    }
  }
  return at;
}

function itemsOf(body) {
  const rows = markedLines(body);
  const firsts = firstLines(rows);
  const items = acceptanceCriteria(body);
  if (firsts.length !== items.length) {
    throw new Error("the checklist's lines do not match the items dod-guard reads from it");
  }
  return items.map((item, n) => ({ ...item, at: extentOf(rows, firsts[n], item.text.split("\n").length - 1) }));
}

// The Measured items of a body that hold the owner's words.
export function itemsHolding(body, words) {
  const wanted = normalized(words);
  const holds = (text) => text.startsWith("Measured:") && text.includes(wanted);
  return itemsOf(body).filter((item) => holds(normalized(item.text)));
}

// The body without the one Measured item that holds the words, and that
// item's text (null when there is none). Two such items throw, because
// removing either could take the wrong line off the checklist.
export function withoutLine(body, words) {
  const held = itemsHolding(body, words);
  if (held.length > 1) {
    throw new Error(`${held.length} Measured lines hold those words, so none was taken off the checklist`);
  }
  if (held.length === 0) {
    return { body: String(body ?? ""), text: null };
  }
  const gone = new Set(held[0].at);
  const kept = markedLines(body).filter((_, at) => !gone.has(at));
  return { body: kept.map((row) => row.text).join(endingOf(body)), text: held[0].text };
}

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

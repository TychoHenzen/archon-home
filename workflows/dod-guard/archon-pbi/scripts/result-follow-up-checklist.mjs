// Edits to the checklist of an issue or a pull request body when a result
// leaves for a follow-up (#163). The items are the ones dod-guard's merge
// check reads, because they come from its own parser, so the line that
// leaves is the line that check would have refused.
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { endingOf } from "./result-follow-up-section.mjs";
import { normalized } from "./result-follow-up-text.mjs";

const { acceptanceCriteria, markedLines, sectionBounds } = await importDodGuard("lib", "acceptance-criteria.mjs");

const CHECKBOX = /^\s*- \[[ xX]\]/u;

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

const LABEL = "Measured:";

// What a Measured item says after its label, on one line, or null for any
// other item.
function measuredText(item) {
  const text = normalized(item.text);
  return text.startsWith(LABEL) ? text.slice(LABEL.length).trim() : null;
}

// The Measured items of a body that say more than the words, or the words.
export function itemsMentioning(body, words) {
  const wanted = normalized(words);
  return itemsOf(body).filter((item) => measuredText(item)?.includes(wanted));
}

// The Measured items of a body whose whole bound is the owner's words: the
// line's text after its label, or after the command that it names (`command`:
// bound), is exactly the words. A line with more bound than the words, or the
// words only as the end of a longer bound, is none: the move files the words
// and takes the whole line off the checklist, so any other match would file
// a shorter bound than the owner's.
export function itemsHolding(body, words) {
  const wanted = normalized(words);
  const holds = (text) => text === wanted || text?.endsWith(`\`: ${wanted}`);
  return itemsOf(body).filter((item) => holds(measuredText(item)));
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

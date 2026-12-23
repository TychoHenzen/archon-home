// The lines of an issue's body that a split has to account for (slices-plan.mjs).
// refine-spec cuts a composite issue by saying which slice takes each line, so
// a line nobody took is refused before anything is filed, and no part of the
// request can go missing in the cut.
import { specKind } from "./spec.mjs";

export const plainText = (body) => String(body ?? "").replace(/\r\n/gu, "\n");

const HEADING = /^\s*#{1,6}\s/u;
const COMMENT = /^\s*<!--.*-->\s*$/u;
const WORDS = /[\p{L}\p{N}]/u;
const QUOTE = /^\s*>\s?/u;
// A spec's own sections say what it asks for. Every slice of an earlier split
// quotes the whole first request, so counting a spec's `## Request` would cut
// the other slices' work out of this one a second time.
const NOT_SCOPE = new Set(["## Request", "## Implementation notes"]);

// Every line of the body, with its number from 1, the `## ` section it stands
// in, and whether a slice has to account for it (`counts`).
export function bodyLines(body) {
  const spec = specKind(body) !== null;
  let section = "";
  return plainText(body)
    .split("\n")
    .map((text, index) => {
      section = /^## /u.test(text) ? text.trim() : section;
      const said = text.replace(QUOTE, "");
      const silent = HEADING.test(said) || COMMENT.test(said) || !WORDS.test(said);
      return { number: index + 1, text, section, counts: !silent && !(spec && NOT_SCOPE.has(section)) };
    });
}

// The body as refine-spec reads it before it writes the plan: a number in
// front of each line that counts, and none in front of the others.
export const numberedText = (body) =>
  bodyLines(body)
    .map(({ number, text, counts }) => `${counts ? String(number).padStart(4) : "    "}  ${text}`)
    .join("\n");

// "3-5, 9" as [3, 4, 5, 9]. An empty value names no line.
export function lineNumbers(value) {
  const parts = String(value ?? "")
    .split(",")
    .map((part) => part.trim());
  return parts.filter(Boolean).flatMap((part) => {
    const [, first, last = first] = /^(\d+)(?:-(\d+))?$/u.exec(part) ?? [];
    if (first === undefined || Number(last) < Number(first)) {
      throw new Error(`"${part}" is not a line number or a range such as 3-5`);
    }
    return Array.from({ length: Number(last) - Number(first) + 1 }, (_, index) => Number(first) + index);
  });
}

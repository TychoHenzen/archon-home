// Strict source-ordered literal evidence with actual JSON whitespace boundaries.
// Whitespace in the output (line breaks and indentation of a printed
// report) never decides whether an excerpt is the output's own.
export const squeezed = (text) => String(text ?? "").replace(/\s+/gu, " ").trim();

const WORD_END = /[\p{L}\p{M}\p{N}_]$/u;
const WORD_START = /^[\p{L}\p{M}\p{N}_]/u;

// A substring that cuts a token can change its meaning (12 into 1, for
// example). Check both edges, including signs and decimal/group separators.
function escapedSpace(text, at) {
  if (!/[nrt]/u.test(text[at - 1] ?? "")) return false;
  let start = at - 2;
  while (start >= 0 && text[start] === "\\") start -= 1;
  return (at - 2 - start) % 2 === 1;
}

function jsonOutput(output) {
  try { JSON.parse(output); return true; } catch { return false; }
}

function cutsNumber(before, after) {
  return (/\p{N}$/u.test(before) && /^[.,]\p{N}/u.test(after))
    || (/(?:\p{N}[.,]|[-+−])$/u.test(before) && /^\p{N}/u.test(after));
}

function cutsToken(text, at, json) {
  if (json && escapedSpace(text, at)) return false;
  const before = text.slice(Math.max(0, at - 4), at);
  const after = text.slice(at, at + 4);
  return (WORD_END.test(before) && WORD_START.test(after)) || cutsNumber(before, after);
}

function fragmentEnd(text, fragment, { offset, json }) {
  for (let start = text.indexOf(fragment, offset); start >= 0; start = text.indexOf(fragment, start + 1)) {
    const end = start + fragment.length;
    if (!cutsToken(text, start, json) && !cutsToken(text, end, json)) return end;
  }
  return -1;
}

// An explicit omission joins distant literal excerpts without allowing them
// to appear out of order or be quoted again from the same position.
export function quotesOutput(output, evidence) {
  const full = squeezed(output);
  const json = jsonOutput(output);
  if (fragmentEnd(full, squeezed(evidence), { offset: 0, json }) >= 0) return true;
  const fragments = evidence.split(/\r?\n[ \t]*\[\.\.\.\][ \t]*\r?\n/u).map(squeezed);
  let end = 0;
  return fragments.length > 1 && fragments.every((fragment) => {
    if (!fragment) return false;
    end = fragmentEnd(full, fragment, { offset: end, json });
    return end >= 0;
  });
}

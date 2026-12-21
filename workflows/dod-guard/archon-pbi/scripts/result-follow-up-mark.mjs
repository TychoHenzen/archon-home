// The marks that let a run find what an earlier run already did (#163). A mark
// holds a short key of the owner's words, so words that differ only in their
// spacing give the same key. A mark is an HTML comment, so a reader of the
// issue or the follow-up sees none.
import { createHash } from "node:crypto";
import { normalized } from "./result-follow-up-text.mjs";

const keyOf = (words) => createHash("sha1").update(normalized(words)).digest("hex").slice(0, 12);

// The mark in the follow-up's own body, put there when it is filed, so that
// the issue is never filed without it: a run that stopped right after the
// filing finds the follow-up by this mark.
export const filingMark = ({ issue, words }) => `<!-- pbi-result-follow-up of=#${issue} words=${keyOf(words)} -->`;

// The mark in the note on the issue, which says the note was posted.
export const noteMark = ({ number, words }) => `<!-- pbi-result-follow-up to=#${number} words=${keyOf(words)} -->`;

export const holdsMark = (body, mark) => String(body ?? "").includes(mark);

// The tester's `rerecord`: the words of the issue that call for a saved
// expected-output file to change, such as a generated ship that a test
// compares with a committed file (owner, 2026-12-11, archon-home #90). Only
// the issue's own words allow the build to record such a file again.
import { oneLine, wrong } from "./tdd-checks.mjs";

// A quote with its blockquote `>` markers dropped and every run of
// whitespace one space, so words copied over several lines of the issue read
// as one line, with no marker left to count as a word.
const flat = (text) =>
  String(text ?? "")
    .replace(/^[ \t]*>[ \t]?/gmu, "")
    .replace(/\s+/gu, " ")
    .trim();

// Text as a quote is matched against it: flat, typographic quote marks made
// plain, and the case ignored, since a quote often starts mid-sentence.
const plain = (text) =>
  flat(text)
    .replace(/[“”]/gu, '"')
    .replace(/[‘’]/gu, "'")
    .toLowerCase();

// ASSUMPTION: three words is the shortest quote that says what changes, such
// as "adds a galley"; one or two words, such as "galley", turn up in almost
// any issue and say nothing about a saved file.
const FEWEST_WORDS = 3;

// The words must be in `body`, the issue's text. Returns { words }, the quote
// with its quote marks dropped, or "" when the tester named none, or
// { wrong } when the issue does not hold them.
export function rerecordVerdict({ body, words, issue }) {
  const quote = flat(words)
    .replace(/^["'“‘]+|["'”’]+$/gu, "")
    .trim();
  if (!quote) {
    return { words: "" };
  }
  if (quote.split(" ").length < FEWEST_WORDS) {
    return {
      wrong: wrong(
        `\`rerecord\` quotes only "${quote}". Quote at least ` +
          `${FEWEST_WORDS} words of #${issue}: the phrase that says what ` +
          "changes in the saved output.",
      ),
    };
  }
  if (!plain(body).includes(plain(quote))) {
    return {
      wrong: wrong(
        `\`rerecord\` quotes words that #${issue} does not hold: ` +
          `"${oneLine(quote, 300)}". Copy the issue's own words exactly, ` +
          "or leave `rerecord` empty when the issue does not call for a " +
          "saved file to change.",
      ),
    };
  }
  return { words: quote };
}

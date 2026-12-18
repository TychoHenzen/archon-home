// The text a filed discovery's issue is made of, apart from its title and
// markers: the combined issue's note, its moved corrections and its context,
// and the open questions of any issue.
import { text } from "./decisions.mjs";

export const NOTE =
  "This is the combined housekeeping issue: nothing in it changes what a player or user sees. " +
  "While it is open and still built, pbi-discovery-queue adds each new housekeeping record to it " +
  "as a comment instead of filing another issue.";

// What a combined housekeeping issue says about the corrections that an earlier
// combined issue took after refinement split it.
const movedLines = (moved) =>
  [...new Set(moved.map(({ from }) => from))].flatMap((from) => [
    "",
    `Moved from #${from}, which was split before these corrections were added to it:`,
    "",
    ...moved.filter((item) => item.from === from).map(({ text: line }) => `- ${line}`),
  ]);

// A combined issue lists its items where another issue has its context.
export function contextLines(decision, { items, moved }) {
  if (decision.kind !== "housekeeping") {
    return [text(decision.context)];
  }
  const context = text(decision.context);
  const list = items.map(({ text: line }) => `- ${line}`);
  return [...(context === "" ? [] : [context, ""]), ...list, ...movedLines(moved)];
}

export function questionLines(decision) {
  const questions = (decision.questions ?? []).map((question) => `- ${text(question)}`);
  return questions.length > 0 ? ["", "## Open questions", "", ...questions] : [];
}

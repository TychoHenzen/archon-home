// The issue a filed discovery becomes: its layout for refinement, the sources
// it names, and, for a combined housekeeping issue, the items that fit its
// size limit.
import { refMarker } from "../../archon-pbi/scripts/discoveries.mjs";
import { pbiIssue } from "../../archon-shared/scripts/backlog.mjs";
import { COMBINED_BODY_LIMIT, itemsOf, targetOf, text } from "./decisions.mjs";

// Where the records came from: each root and the run that found it there. In
// an issue filed in another repository a bare #12 would name that
// repository's issue, so the root is named with its own repository there.
export function sourcesOf(refs, queue, target) {
  const byRef = new Map(queue.records.map((record) => [record.ref, record]));
  const home = target && target !== queue.repository ? queue.repository : "";
  const seen = new Set();
  const parts = [];
  for (const ref of refs) {
    const record = byRef.get(ref);
    const label = `${home}#${record.issue} (${record.queue ? `pbi-${record.queue}-queue ` : ""}run ${record.run})`;
    if (!seen.has(label)) {
      seen.add(label);
      parts.push(label);
    }
  }
  return parts.join(", ");
}

// What a combined housekeeping issue says about the corrections that an earlier
// combined issue took after refinement split it.
const movedLines = (moved) =>
  [...new Set(moved.map(({ from }) => from))].flatMap((from) => [
    "",
    `Moved from #${from}, which was split before these corrections were added to it:`,
    "",
    ...moved.filter((item) => item.from === from).map(({ text: line }) => `- ${line}`),
  ]);

// A filed discovery's issue, in add-backlog-idea's layout so the refine queue
// takes it from Backlog. The markers let a pass that stopped after the create
// find the issue again instead of filing it twice, and the build queue reads
// them to take the issue after the owner's own (route.mjs). A combined
// housekeeping issue says that later runs add to it.
//
// A combined issue lists its items and stays within COMBINED_BODY_LIMIT, so
// refinement can quote it whole. `carried` holds the corrections to move into
// it, each `{ refs, text, from }`, oldest first. The first item always goes in
// (a body that cannot hold even that is a problem), then the carried ones, then
// the other items in order, each only while the body still fits. The result's
// `refs` are the records whose items made it in, and `moved` the carried
// corrections that did; every other record waits for a later run.
export function issueTextOf(queue) {
  return (decision, carried = []) => {
    const target = targetOf(queue, decision.repository) || queue.repository;
    const questions = (decision.questions ?? []).map((question) => `- ${text(question)}`);
    const at = target === queue.repository ? queue.base.branch : `${queue.repository}'s ${queue.base.branch}`;
    const combined = decision.kind === "housekeeping";
    const lay = (items, moved) => {
      const refs = combined ? items.flatMap((item) => item.refs) : decision.refs;
      const sources = sourcesOf(refs, queue, target);
      const found = `Found by ${sources}, and checked against ${at} at ${queue.base.sha} by pbi-discovery-queue.`;
      const context = text(decision.context);
      const list = items.map(({ text: line }) => `- ${line}`);
      const middle = combined ? [...(context === "" ? [] : [context, ""]), ...list, ...movedLines(moved)] : [context];
      const lines = [
        `# ${text(decision.title)}`,
        ...[...refs, ...moved.flatMap((item) => item.refs)].map(refMarker),
        "## Idea",
        "",
        text(decision.idea),
        "",
        "## Context",
        "",
        ...middle,
        "",
        found,
        ...(combined
          ? [
              "",
              "This is the combined housekeeping issue: nothing in it changes what a player or user sees. " +
                "While it is open and still built, pbi-discovery-queue adds each new housekeeping record to it " +
                "as a comment instead of filing another issue.",
            ]
          : []),
        ...(questions.length > 0 ? ["", "## Open questions", "", ...questions] : []),
      ];
      return { ...pbiIssue(lines.join("\n")), refs, moved };
    };
    if (!combined) {
      return lay([], []);
    }
    const items = itemsOf(decision);
    const first = lay(items.slice(0, 1), []);
    if (first.problem !== "") {
      return first;
    }
    if (first.body.length > COMBINED_BODY_LIMIT) {
      const size = `${first.body.length} characters with only its first item`;
      const limit = `over the ${COMBINED_BODY_LIMIT} a combined housekeeping issue may take`;
      return { ...first, problem: `the issue is ${size}, ${limit}: shorten its idea, context and questions` };
    }
    const kept = items.slice(0, 1);
    const moved = [];
    const fits = (next) => next.problem === "" && next.body.length <= COMBINED_BODY_LIMIT;
    for (const item of carried) {
      if (!fits(lay(kept, [...moved, item]))) {
        break;
      }
      moved.push(item);
    }
    for (const item of items.slice(1)) {
      if (!fits(lay([...kept, item], moved))) {
        break;
      }
      kept.push(item);
    }
    return lay(kept, moved);
  };
}

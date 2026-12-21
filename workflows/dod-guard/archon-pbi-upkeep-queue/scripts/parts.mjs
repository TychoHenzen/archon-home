// How many issues one package's alerts are filed as. Refinement quotes a filed
// issue whole inside its 8000-character refined body, so an issue is held to a
// bound, and a package whose alerts pass it is filed as several parts (#195).
import { bySeverity } from "./alerts.mjs";
import { issueTextOf } from "./texts.mjs";

// The longest body a filed alert issue may have, the bound #148 set for the
// combined housekeeping issue (COMBINED_BODY_LIMIT in archon-pbi-discovery-queue).
// ASSUMPTION: the owner's "fits whole" means the same 4000 here, which leaves
// about half of refinement's 8000 for the spec beside the quote.
export const ISSUE_BODY_LIMIT = 4000;

const tooLong = (text) => text.body.length > ISSUE_BODY_LIMIT;

// The issues to file for one planned package: [{ alerts, title, body, problem }],
// the most severe alerts in the first. A package that fits is one issue with its
// alerts in number order, worded as before the split existed. Otherwise the
// alerts are dealt, most severe first, then lowest number, filling each part up
// to the bound before starting the next, so the run files as few parts as it
// can. Each part is measured with the largest part count it could carry, so its
// "of N" is never longer than the one it is filed with.
export function partsOf(action, runId) {
  const whole = issueTextOf(action, runId);
  if (!tooLong(whole)) {
    return [{ alerts: action.alerts, ...whole }];
  }
  const all = action.alerts.length;
  const measure = (alerts, index) => issueTextOf({ ...action, alerts }, runId, { index, total: all, all });
  const dealt = [];
  let current = [];
  for (const alert of [...action.alerts].sort(bySeverity)) {
    if (current.length > 0 && tooLong(measure([...current, alert], dealt.length + 1))) {
      dealt.push(current);
      current = [];
    }
    current.push(alert);
  }
  dealt.push(current);
  return dealt.map((alerts, at) => {
    const text = issueTextOf({ ...action, alerts }, runId, { index: at + 1, total: dealt.length, all });
    const over = `part ${at + 1} of ${dealt.length} has ${text.body.length} characters, over ${ISSUE_BODY_LIMIT}`;
    return { alerts, ...text, problem: text.problem || (tooLong(text) ? over : "") };
  });
}

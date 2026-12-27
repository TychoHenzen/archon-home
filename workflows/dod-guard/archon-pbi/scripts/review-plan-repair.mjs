// What a script can settle in a planner's reply without judgement, so a slip
// in bookkeeping never costs a review: the array a reply wrapped in an object,
// and the scanner list of a file's scanner check, which is always every
// violation of that file (review-pr "Plan"). Between 2026-12-25 and
// 2026-12-27 one omitted S id in such a list parked odd-assembly #42, because
// nothing but the planner could add it.

const FILE_PREFIX = "file:";

function fileOf(slot) {
  return typeof slot === "string" && slot.startsWith(FILE_PREFIX) ? slot.slice(FILE_PREFIX.length) : null;
}

// The plan array of a planner's reply. A model sometimes wraps the array in
// an object, such as {"plan": [...]} or PowerShell's {"value": [...], "Count": 2}.
// An object with exactly one array is read as that array, and a payload that
// is a JSON string holds the plan encoded twice. Anything else is returned as
// it is, for check-plan to refuse by name.
export function planOf(text) {
  const parsed = JSON.parse(text);
  const value = typeof parsed === "string" ? JSON.parse(parsed) : parsed;
  if (Array.isArray(value) || value === null || typeof value !== "object") {
    return value;
  }
  const lists = Object.values(value).filter(Array.isArray);
  return lists.length === 1 ? lists[0] : value;
}

function idsByFile(violations) {
  const byFile = new Map();
  for (const { id, file } of violations) {
    byFile.set(file, [...(byFile.get(file) ?? []), id]);
  }
  return byFile;
}

const isList = (value) => Array.isArray(value) && value.every((id) => typeof id === "string");

// Applies `change` to every question of every entry that has questions. An
// entry or question of the wrong shape passes through for check-plan to name.
function mapQuestions(plan, change) {
  if (!Array.isArray(plan)) {
    return plan;
  }
  return plan.map((entry) => {
    if (!Array.isArray(entry?.questions)) {
      return entry;
    }
    const state = {};
    const isQuestion = (question) => question !== null && typeof question === "object";
    const asked = (question) => (isQuestion(question) ? change(question, entry.slot, state) : question);
    return { ...entry, questions: entry.questions.map(asked) };
  });
}

// A question that lists one of its file's violations is that file's scanner
// check, so its list becomes all of them. Nothing is taken out: an id of
// another file stays for check-plan to refuse, since only the planner knows
// which slot it meant.
export function completeScanner(plan, violations) {
  const byFile = idsByFile(violations);
  const repairs = [];
  const completed = mapQuestions(plan, (question, slot) => {
    const own = byFile.get(fileOf(slot)) ?? [];
    if (!isList(question.scanner) || !question.scanner.some((id) => own.includes(id))) {
      return question;
    }
    const added = own.filter((id) => !question.scanner.includes(id));
    if (added.length === 0) {
      return question;
    }
    repairs.push(`question ${question.id} now lists ${added.join(", ")}, the rest of its file's violations`);
    return { ...question, scanner: [...question.scanner, ...added] };
  });
  return { plan: completed, repairs };
}

const withoutScanner = ({ scanner: _scanner, ...rest }) => rest;

// The planner's last round. A scanner list the planner still has wrong is cut
// down to what check-plan accepts instead of stopping the review: an id of
// another file leaves the list, a list left empty or not a list of ids comes
// off its question, and a slot's second scanner check loses its list. A
// violation no question lists is kept in the review as the scanner reported
// it (review-pr "Merge"), so this can post a finding a check would have
// dropped, and never drops one.
export function settleScanner(plan, violations) {
  const byFile = idsByFile(violations);
  const repairs = [];
  const settled = mapQuestions(plan, (question, slot, state) => {
    if (question.scanner === undefined) {
      return question;
    }
    const own = byFile.get(fileOf(slot)) ?? [];
    const listed = isList(question.scanner) ? question.scanner.filter((id) => own.includes(id)) : [];
    if (listed.length === 0 || state.checked) {
      repairs.push(`question ${question.id} lost its scanner list, which named no violation it may check`);
      return withoutScanner(question);
    }
    state.checked = true;
    if (listed.length !== question.scanner.length) {
      repairs.push(`question ${question.id} lost the scanner ids of other files`);
    }
    return { ...question, scanner: own };
  });
  return { plan: settled, repairs };
}

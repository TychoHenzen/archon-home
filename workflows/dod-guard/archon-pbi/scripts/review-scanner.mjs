// The scanner checks of a review plan, settled by script so a slip in
// bookkeeping never costs a review. A file's scanner check is one question on
// that file's slot that lists every violation of the file and carries each
// one's line, rule and message (review-pr "Plan"). Which question that is can
// be read off the ids a planner listed, so no planner is asked to count them.
// Between 2026-12-25 and 2026-12-27 one omitted S id parked odd-assembly #42,
// and a check a planner put on a generated file's slot stopped another review.

const FILE_PREFIX = "file:";

function fileOf(slot) {
  return typeof slot === "string" && slot.startsWith(FILE_PREFIX) ? slot.slice(FILE_PREFIX.length) : null;
}

const isList = (value) => Array.isArray(value) && value.every((id) => typeof id === "string");
const isQuestion = (question) => question !== null && typeof question === "object";

// The plan's entries that hold questions. An entry of another shape passes
// through for check-plan to refuse by name.
function asking(plan) {
  return Array.isArray(plan) ? plan.filter((entry) => Array.isArray(entry?.questions)) : [];
}

// `question` as the scanner check of `file`, whose violations are `findings`.
function scannerQuestion(question, file, findings) {
  const details = findings.map(({ id, line, rule, message }) => `${id} L${line} ${rule}: ${message}`);
  return {
    ...question,
    files: [file],
    scanner: findings.map(({ id }) => id),
    question: "At the reviewed head, does each finding appear, is the path excluded, " +
      "and does the rule apply? " + details.join("; "),
  };
}

// Moves a scanner check to the slot of the file its violations are in. The
// slot it leaves keeps a question, so the file a planner asked about is still
// reviewed. A target with no room is left for check-plan to refuse.
function moveQuestion(entry, target, question, corrected) {
  if (target.questions.length >= 2 || target.questions.some((item) => item?.scanner?.length)) {
    return false;
  }
  target.questions.push(corrected);
  if (entry.questions.length > 1) {
    entry.questions.splice(entry.questions.indexOf(question), 1);
    return true;
  }
  entry.questions = [{
    id: `${question.id}-output`,
    lens: question.lens,
    files: [entry.slot.slice(FILE_PREFIX.length), ...corrected.files],
    question: "What changes in this file, and does it agree with the corresponding source change?",
    risk: "The changed files could disagree.",
  }];
  return true;
}

// Every round. A scanner list whose ids all belong to one file names that
// file's check: it is given the rest of the file's violations, and moved to
// the file's slot when the planner put it on another. A list that names two
// files or an unknown id is left alone, since only the planner knows which
// slot it meant. Changes the plan in place and returns what it changed.
export function alignScannerQuestions(plan, violations) {
  const byId = new Map(violations.map(({ id, file }) => [id, file]));
  const entries = asking(plan).filter((entry) => fileOf(entry.slot) !== null);
  const slots = new Map(entries.map((entry) => [entry.slot, entry]));
  const repairs = [];
  for (const entry of entries) {
    for (const question of [...entry.questions]) {
      if (!isQuestion(question) || !isList(question.scanner) || !question.scanner.length) continue;
      const files = new Set(question.scanner.map((id) => byId.get(id)));
      const [file] = files;
      const target = slots.get(`${FILE_PREFIX}${file}`);
      if (files.size !== 1 || !file || !target) continue;
      const findings = violations.filter((item) => item.file === file);
      const corrected = scannerQuestion(question, file, findings);
      if (target !== entry) {
        if (moveQuestion(entry, target, question, corrected)) {
          repairs.push(`question ${question.id} moved to ${target.slot}, the file of its violations`);
        }
      } else if (findings.some(({ id }) => !question.scanner.includes(id))) {
        Object.assign(question, corrected);
        repairs.push(`question ${question.id} now lists every violation of ${file}`);
      }
    }
  }
  return repairs;
}

// The planner's last round. A scanner list the planner still has wrong is cut
// down to what check-plan accepts instead of stopping the review: the first
// list on a slot that names a violation of the slot's file becomes that
// file's check, and every other list comes off its question. A violation no
// question lists is kept in the review as the scanner reported it (review-pr
// "Merge"), so this can post a finding a check would have dropped, and never
// drops one. Changes the plan in place and returns what it changed.
export function settleScanner(plan, violations) {
  const repairs = [];
  for (const entry of asking(plan)) {
    const file = fileOf(entry.slot);
    const findings = violations.filter((item) => item.file === file);
    let checked = false;
    for (const question of entry.questions) {
      if (!isQuestion(question) || question.scanner === undefined) continue;
      const listed = isList(question.scanner) ? question.scanner : [];
      const own = listed.filter((id) => findings.some((item) => item.id === id));
      if (own.length === 0 || checked) {
        delete question.scanner;
        repairs.push(`question ${question.id} lost its scanner list, which named no violation it may check`);
        continue;
      }
      checked = true;
      if (own.length === listed.length && own.length === findings.length) continue;
      const strays = own.length !== listed.length;
      Object.assign(question, scannerQuestion(question, file, findings));
      repairs.push(
        strays
          ? `question ${question.id} lost the scanner ids of other files`
          : `question ${question.id} now lists every violation of ${file}`,
      );
    }
  }
  return repairs;
}

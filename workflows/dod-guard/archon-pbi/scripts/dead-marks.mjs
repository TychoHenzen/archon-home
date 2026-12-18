// The marks that count the resumes a dead run was given (dead-runs.mjs). A mark
// is a file named <run id>.<number>, made in one step that fails when it is
// there, so two dispatch runs never claim the same resume.
import { readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// ASSUMPTION: a run that died three more times dies of its own work and not of
// the machine's trouble.
export const RESUMES = 3;

// A resumed run gets a new process once Archon accepts it.
// ASSUMPTION: that takes less than 30 minutes. It took under two on
// 2026-12-17, but starts took up to 40 that morning while memory was short, and
// the sweep does not run then.
export const RESUME_GRACE_MS = 30 * 60_000;
// Archon's retention drops a run after three days, and its mark with it here.
const KEEP_MARKS_MS = 7 * 24 * 60 * 60_000;

const markOf = (marks, id, number) => join(marks, `${id}.${number}`);

// How long ago each of the run's marks was made.
function agesOf(marks, id, now) {
  const numbers = Array.from({ length: RESUMES }, (_, index) => index + 1);
  return numbers
    .map((number) => statSync(markOf(marks, id, number), { throwIfNoEntry: false }))
    .filter(Boolean)
    .map(({ mtimeMs }) => now - mtimeMs);
}

// Claims the run's next resume by making its mark. Returns "resume", "wait"
// while the last resume may still be under way, or "abandon" once all of them
// are spent.
export function claim(marks, id, now) {
  const ages = agesOf(marks, id, now);
  if (ages.some((age) => age < RESUME_GRACE_MS)) {
    return "wait";
  }
  if (ages.length >= RESUMES) {
    return "abandon";
  }
  try {
    writeFileSync(markOf(marks, id, ages.length + 1), "", { flag: "wx" });
    return "resume";
  } catch (error) {
    if (error.code === "EEXIST") {
      return "wait";
    }
    throw error;
  }
}

export function dropOldMarks(marks, now) {
  for (const name of readdirSync(marks)) {
    const mark = join(marks, name);
    if (now - statSync(mark, { throwIfNoEntry: false })?.mtimeMs > KEEP_MARKS_MS) {
      rmSync(mark, { force: true });
    }
  }
}

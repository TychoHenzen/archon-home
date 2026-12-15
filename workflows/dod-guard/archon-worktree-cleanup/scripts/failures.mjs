// Why a cleanup step failed, as one sentence for the person who reads the
// failed run. The step's JSON report holds every entry.

// The line of a command's error that says what went wrong. Git puts it on a
// line of its own after the command that ran.
function reasonOf(entry) {
  const error = typeof entry === "string" ? entry : entry.error;
  const lines = error.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  return lines.find((line) => /^(?:fatal|error):/u.test(line)) ?? lines[0] ?? "no reason given";
}

// The sentence for `failed`, a report's failed entries, or undefined when
// nothing failed. One cause often fails many entries, so it gives the reason
// most of them share. `one` and `many` say what an entry is.
export function failureSentence(failed, [one, many]) {
  if (failed.length === 0) return undefined;
  const counts = new Map();
  for (const reason of failed.map(reasonOf)) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  const [reason, count] = [...counts].sort((a, b) => b[1] - a[1])[0];
  const others = failed.length - count;
  const rest = others > 0 ? ` (and ${others} more for other reasons)` : "";
  return `${count} ${count === 1 ? one : many} failed: ${reason}${rest}`;
}

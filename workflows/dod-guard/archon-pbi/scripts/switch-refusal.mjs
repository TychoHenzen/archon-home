// The refusal of pbi-step's checkout node (branch.mjs) when the checkout holds
// changed files that no step of the run left.
// The paths a refusal names. Archon shows a failed node's last 2,000
// characters of stderr as its error, which is what the queue's hold reads, so
// the refusal is one sentence that stays whole: a list of sixty paths printed
// after it was cut in the middle of a file name (#206).
const NAMED_PATHS = 5;

export function refusal(branch, paths) {
  const count = paths.length;
  const held = `${count} changed file${count === 1 ? "" : "s"}`;
  const more = count > NAMED_PATHS ? ` and ${count - NAMED_PATHS} more` : "";
  const named = `${paths.slice(0, NAMED_PATHS).join(", ")}${more}`;
  const left = `no step of this run left ${count === 1 ? "it" : "them"}`;
  const why = `${left}, so the switch was refused and every file stays as it was`;
  return `The checkout held ${held} before the switch to ${branch}, and ${why}: ${named}.`;
}

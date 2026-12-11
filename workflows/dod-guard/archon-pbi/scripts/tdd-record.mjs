// The checks on what the build's record of a saved expected-output file
// changed (archon-home #90). When a gate fails on the implementer's change,
// tdd-cli.mjs records the saved files again from the new code and asks these
// functions whether to keep what that changed. tdd-rerecord.mjs judges the
// words the tester named for it.
import { under, wrong } from "./tdd-checks.mjs";

// The paths under any of `roots`, and the rest.
export const pathsUnder = (paths, roots) =>
  paths.filter((path) => under(path, roots));
export const pathsOutside = (paths, roots) =>
  paths.filter((path) => !under(path, roots));

// The implementer's change failed a gate, and recording the saved files
// again from the new code changed `recorded`, and `stray` outside them.
// The recorded files stay only when the tester named `words` of the issue
// that call for the change; otherwise the change is thrown away, as any
// change that breaks a saved file's comparison is. `failed` is what the gate
// said before the record.
export function recordedVerdict({ recorded, stray, words, issue, failed }) {
  if (stray.length > 0) {
    const paths = stray.slice(0, 5).join(", ");
    return wrong(
      "recording the saved files again also changed paths outside them: " +
        `${paths}. The gate saw: ${failed}`,
    );
  }
  if (!words) {
    const files = recorded.slice(0, 5).join(", ");
    return wrong(
      `your change alters what ${files} holds, saved output that the tests ` +
        `compare the code with, and the tester named no words of #${issue} ` +
        "that call for that, so the build did not record it again. " +
        `If #${issue} does not ask for that output to change, fix the ` +
        "change. If it does, hand the case back, quote those words of the " +
        `issue, and the tester names them. The gate saw: ${failed}`,
    );
  }
  return null;
}

// The paragraph the commit that carries the recorded files opens with, so
// the pull request's reviewer reads who wrote them and why.
export function recordedNote({ recorded, words, issue }) {
  const files = recorded.join(", ");
  return (
    `Recorded again by the build from the new code: ${files}.\n` +
    `#${issue} calls for this change: "${words}"`
  );
}

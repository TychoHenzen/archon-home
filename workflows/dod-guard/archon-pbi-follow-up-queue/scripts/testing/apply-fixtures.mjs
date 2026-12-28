// What apply's tests share: a follow-up that is due, its recorded command output, the question seam, and one call
// that applies verdicts to a fake GitHub.
import { readFileSync, writeFileSync } from "node:fs";
import { followUpOf } from "../../../archon-pbi/scripts/result-follow-up.mjs";
import { followUpBody } from "../../../archon-pbi/scripts/testing/follow-up-body.mjs";
import { scratch } from "../../../archon-shared/scripts/testing.mjs";
import { applyVerdicts } from "../apply.mjs";
import { executeCommand } from "../execute.mjs";
import { outputPath, queuePath, ranPath, readJson } from "../run-files.mjs";

const NOW = Date.parse("2026-12-18T09:00:00Z");
const BASE = { branch: "main", sha: "1a2b3c4d5e6f" };

// A command that prints one evening's daily review, as the Measured line's command does.
const review = (runs, timeouts) =>
  `echo 'Daily review, evening of 2026-12-17'; echo 'working runs: ${runs}'; echo 'pick timeouts: ${timeouts}'`;
export const SIX_RUNS = review(6, 0);
export const TWO_TIMEOUTS = review(5, 2);
export const QUIET = review(0, 0);

// A follow-up that waits for issue #200, and whose Measured line names `command`.
export const dueFollowUp = (command, days = 1, issue = 121) => ({
  issue,
  follows: "#200",
  followedIn: "o/r",
  closedAt: "2026-12-17T08:00:00Z",
  days,
  line: followUpOf(followUpBody()).line,
  command,
});

// Runs each follow-up's command and returns what apply reads.
export function prepare(t, ...followUps) {
  const dir = scratch(t, "follow-up-apply-");
  const reads = followUps.map(({ issue }) => ({ issue, command: `gh issue view ${issue} --json state` }));
  writeFileSync(queuePath(dir), JSON.stringify({ repository: "o/r", followUps: reads }));
  const spawn = (file, args) => {
    const { command } = followUps.find(row => row.issue === Number(args[2]));
    const lines = [...command.matchAll(/echo '([^']*)'/gu)].map(match => match[1]);
    return { status: 0, stdout: lines.join("\n") + "\n" };
  };
  executeCommand({ dir, cwd: dir, spawn });
  const ran = new Map(Object.entries(readJson(ranPath(dir))).map(([issue, one]) => [Number(issue), one]));
  const outputs = new Map(followUps.map(({ issue }) => [issue, readFileSync(outputPath(dir, issue), "utf8")]));
  return { dir, followUps, ran, outputs };
}

// The question seam: records each question and answers with `result`.
export const asker = (result = { asked: true, parked: true, problem: "" }) => {
  const asks = [];
  return { asks, ask: (args) => (asks.push(args), result) };
};

// A fake GitHub whose calls that match `pattern` fail with a server error.
export const failingOn = (github, pattern) => ({
  ...github,
  run: (command, args) =>
    pattern.test(args.join(" ")) ? { status: 1, stdout: "", stderr: "HTTP 500" } : github.run(command, args),
});

// Applies `verdicts`, one verdict or a list, each for #121 unless it names an issue.
export function apply({ github, prepared, verdicts, ask = asker().ask, askAfterDays = 14 }) {
  const { dir, followUps, ran, outputs } = prepared;
  return applyVerdicts(github.run, {
    repository: "o/r",
    queue: { repository: "o/r", base: BASE, askAfterDays, followUps },
    ran,
    outputs,
    verdicts: [verdicts].flat().map((verdict) => ({ issue: 121, ...verdict })),
    runId: "run-1",
    scratch: dir,
    ask,
    cwd: dir,
    now: NOW,
  });
}

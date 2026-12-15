// What the pbi queues delivered, as Archon metric records under the names the
// bundled sdlc pack uses, so the console's Metrics page and its cards show
// both pipelines the same way: sdlc.prs_opened, sdlc.prs_merged,
// sdlc.prs_abandoned and sdlc.pr_merge_rate per pull request,
// sdlc.issues_built and sdlc.issues_merged per issue, and sdlc.tests_added
// and sdlc.tests_unprotective per merged pull request the judge read.
//
// The queues keep no record of their own, so every figure is read again on
// each run: the pull requests from GitHub, and the runs that worked each
// issue from Archon's run listing. Archon keeps the latest record per metric
// and subject, so a run replaces what an earlier run recorded, and a record
// lives only as long as the run that returned it. A run therefore records its
// whole window again, and the window's default covers the longest one the
// console shows.
//
// A delivery pull request is one from a codex/<issue>- branch in the
// repository itself, the branch next-ticket opens for a PBI (ready.mjs reads
// the same rule). ASSUMPTION: every such pull request counts, whether a queue
// run or a session a person started opened it. Runs are deleted after the
// install's retention days, so the run listing cannot say which older pull
// requests a queue opened, and GitHub does not record it.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import process from "node:process";
import { archonJson } from "../../archon-shared/scripts/archon.mjs";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { ghCalls } from "../../archon-shared/scripts/gh-read.mjs";
import { queueNames, WORKERS } from "../../archon-shared/scripts/worker.mjs";
import { repositoryOf } from "../../archon-pbi/scripts/repository.mjs";

const DAY_MS = 86_400_000;
// The console's Metrics page shows 7, 30 or 90 days.
export const DEFAULT_SINCE = "90d";
const DELIVERY_BRANCH = /^codex\/(\d+)-/u;
// Archon refuses a record that names more runs than this.
const MAX_RUNS = 20;
const PULL_LIMIT = 1000;
// ASSUMPTION: a project starts fewer than 3000 runs within the install's
// retention days (the queues' timers start about 150 a day per repository).
const RUN_LIMIT = 3000;
const BIG = 1 << 30;
// Every queue's tick and its worker run (worker.mjs), the one list of their
// names. The worker's run does the queue's sessions, so it counts as well as
// the tick. Each run's outputs name the issues it worked, and a run that names
// none (the discovery queue's) counts for no issue.
const QUEUE_WORKFLOWS = new Set(Object.keys(WORKERS).flatMap(queueNames));
// The node that judges, in archon-metrics-test-value-judge and in the
// fan-out that launches it. Archon reads which model ran it.
const JUDGE_NODE = "judge";

// The time a window bound names: an ISO date or time, or `<n>d` back from now.
export function sinceTime(since, now = Date.now()) {
  const days = /^(\d+)d$/u.exec(since)?.[1];
  const from = days === undefined ? Date.parse(since) : now - Number(days) * DAY_MS;
  if (Number.isNaN(from)) {
    throw new Error(`since must be an ISO date or time, or a number of days such as 7d; received ${JSON.stringify(since)}`);
  }
  return from;
}

// The issue a delivery pull request belongs to, or null for any other pull request.
export function issueOf(pull) {
  const issue = DELIVERY_BRANCH.exec(pull.headRefName ?? "")?.[1];
  return issue === undefined || pull.isCrossRepository ? null : Number(issue);
}

const count = (name, unit, value, at) => ({ name, kind: "count", unit, value, at });

// One pull request's outcomes, as archon-metrics-prs records them: opened at
// its creation; merged at its merge; abandoned as 1 at its close when it
// closed without merging and else 0, so a reopened one replaces its earlier
// 1; and the merge rate once it is merged or closed.
export function pullOutcomes(pull) {
  const opened = count("sdlc.prs_opened", "prs", 1, pull.createdAt);
  if (pull.state === "OPEN") {
    return [opened, count("sdlc.prs_abandoned", "prs", 0, pull.createdAt)];
  }
  const merged = pull.state === "MERGED";
  const resolved = merged ? pull.mergedAt : pull.closedAt;
  if (!resolved) {
    throw new Error(`GitHub reported ${pull.url} ${pull.state.toLowerCase()} without a time`);
  }
  const rate = { name: "sdlc.pr_merge_rate", kind: "score", unit: "ratio", value: merged ? 1 : 0, at: resolved };
  return merged
    ? [opened, count("sdlc.prs_merged", "prs", 1, resolved), count("sdlc.prs_abandoned", "prs", 0, resolved), rate]
    : [opened, count("sdlc.prs_abandoned", "prs", 1, resolved), rate];
}

const earliest = (times) => times.filter(Boolean).sort()[0] ?? null;

// One issue's outcomes: built when its first delivery pull request opened,
// which is where the build queue's work on it ends, and merged when the first
// of them merged.
export function issueOutcomes(pulls) {
  const built = count("sdlc.issues_built", "issues", 1, earliest(pulls.map(({ createdAt }) => createdAt)));
  const mergedAt = earliest(pulls.filter(({ state }) => state === "MERGED").map(({ mergedAt: at }) => at));
  return mergedAt ? [built, count("sdlc.issues_merged", "issues", 1, mergedAt)] : [built];
}

function outputOf(run, ...nodeIds) {
  const node = run.nodes?.find(({ nodeId, output }) => nodeIds.includes(nodeId) && output);
  try {
    return JSON.parse(node?.output ?? "null");
  } catch {
    return null;
  }
}

// The issues a queue run worked. A run that has ended lists them as `roots`
// in its report, which is what daily-review reads too. A run that is still
// going has no report yet, so the issue its pick took stands in. A run
// started before issue #85 took several roots and named its pick roots.pick.
export function workedIssues(run) {
  const roots = outputOf(run, "report")?.roots;
  if (Array.isArray(roots)) {
    return roots.filter(Number.isInteger);
  }
  const pick = outputOf(run, "pick", "roots.pick");
  return pick?.state === "picked" && Number.isInteger(pick.issue) ? [pick.issue] : [];
}

// The queue runs that worked each issue, oldest first, from Archon's verbose
// run listing. Refinement, build and merge runs all count, since each spent
// on delivering the issue. An issue worked by more runs than a record may
// name keeps its newest, which Archon deletes last.
export function runsByIssue(runs) {
  const byIssue = new Map();
  const oldestFirst = [...runs].sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at));
  for (const run of oldestFirst) {
    for (const issue of QUEUE_WORKFLOWS.has(run.workflow_name) ? workedIssues(run) : []) {
      byIssue.set(issue, [...(byIssue.get(issue) ?? []), run.id].slice(-MAX_RUNS));
    }
  }
  return byIssue;
}

// A record names the runs that did the work. With none left in Archon's
// listing it names none, and Archon then reads the metrics run as its
// producer, whose cost is not the work's.
const withRuns = (record, runs) => (runs?.length ? { ...record, runs } : record);

// Every record of the delivery pull requests and their issues that changed
// at or after `from`: a pull request opened, merged or closed since then, and
// an issue built or merged since then.
export function recordsOf({ repository, pulls, runs, from }) {
  const inWindow = (outcomes) => outcomes.some(({ at }) => Date.parse(at) >= from);
  const delivery = pulls.flatMap((pull) => (issueOf(pull) === null ? [] : [{ ...pull, issue: issueOf(pull) }]));
  const pullRecords = delivery.flatMap((pull) => {
    const outcomes = pullOutcomes(pull);
    return inWindow(outcomes) ? outcomes.map((outcome) => withRuns({ ...outcome, subject: pull.url }, runs.get(pull.issue))) : [];
  });
  const issues = Map.groupBy(delivery, ({ issue }) => issue);
  const issueRecords = [...issues].flatMap(([issue, own]) => {
    const outcomes = issueOutcomes(own);
    const subject = `github.com/${repository}#${issue}`;
    return inWindow(outcomes) ? outcomes.map((outcome) => withRuns({ ...outcome, subject }, runs.get(issue))) : [];
  });
  return [...pullRecords, ...issueRecords];
}

const PULL_FIELDS = "number,url,state,createdAt,mergedAt,closedAt,headRefName,isCrossRepository";

// Every pull request of the repository that changed at or after `from`. A
// pull request opened, merged or closed since then was also updated since
// then, so the search leaves none of them out.
export function readPulls(gh, repository, from) {
  const day = new Date(from).toISOString().slice(0, 10);
  const args = ["pr", "list", "--repo", repository, "--state", "all", "--search", `updated:>=${day}`];
  const pulls = JSON.parse(gh([...args, "--limit", String(PULL_LIMIT), "--json", PULL_FIELDS]));
  if (pulls.length >= PULL_LIMIT) {
    throw new Error(`${repository} has ${PULL_LIMIT} or more pull requests updated since ${day}, more than one read returns; record a shorter window with since`);
  }
  return pulls;
}

const runProcess = (command, args) => spawnSync(command, args, { encoding: "utf8", windowsHide: true, maxBuffer: BIG });

// The project's runs Archon still holds. Archon scopes the listing to the
// project of the working folder, which is the repository's checkout.
export function readRuns(run) {
  return archonJson(run, ["workflow", "runs", "--json", "--verbose", "--limit", String(RUN_LIMIT)]).runs;
}

const github = () => ghCalls({ options: { maxBuffer: BIG }, failure: (args, said) => `gh ${args.slice(0, 2).join(" ")} failed: ${said}` });

function gather(since) {
  const from = sinceTime(since || DEFAULT_SINCE);
  const repository = repositoryOf(process.cwd());
  const pulls = readPulls(github(), repository, from);
  const listed = readRuns(runProcess);
  return { repository, pulls, from, runs: runsByIssue(listed), listed: listed.length };
}

// The `record` node's output: the records, and what they were read from.
export function recordOutput({ repository, pulls, runs, from, listed }) {
  const metrics = recordsOf({ repository, pulls, runs, from });
  const subjects = (name) => metrics.filter((record) => record.name === name).length;
  return {
    metrics,
    repository,
    since: new Date(from).toISOString(),
    pull_requests: subjects("sdlc.prs_opened"),
    issues: subjects("sdlc.issues_built"),
    attributed: metrics.filter(({ runs: named }) => named !== undefined).length,
    // False when the listing was cut short, so older runs may be missing from the records' runs.
    runs_complete: listed < RUN_LIMIT,
  };
}

// The delivery pull requests merged at or after `from`, with the runs that
// worked each, for the test-value judge to fan out over.
export function mergedOutput({ pulls, runs, from }) {
  const prs = pulls
    .filter((pull) => issueOf(pull) !== null && pull.state === "MERGED" && Date.parse(pull.mergedAt) >= from)
    .map((pull) => ({ url: pull.url, merged_at: pull.mergedAt, runs: runs.get(issueOf(pull)) ?? [] }));
  return { prs, urls: prs.map(({ url }) => url) };
}

// The judge's identity on the records. ASSUMPTION: the judge is the one
// bundled with Archon, so it changes only when Archon does, and Archon's
// version names it. The sdlc pack hashes the judge's own files, which a
// script of another pack cannot read from the binary. Archon keeps
// instruments apart, so these counts never mix with a count the sdlc pack's
// own metrics workflow recorded for the same pull request.
export function judgeInstrument(run) {
  const reply = run("archon", ["--version"]);
  const version = /v(\d+\.\d+\.\d+[\w.-]*)/u.exec(reply.stdout ?? "")?.[1];
  if (reply.status !== 0 || !version) {
    throw new Error("archon --version did not report a version, so the judge's records cannot name it");
  }
  return `test-value-judge:archon-${version}`;
}

// The fan-out's verdicts as per-pull-request counts: the tests the pull
// request added or changed, and those of them that protect nothing. Both
// counts name the judge, so their ratio never mixes two judges. A pull
// request whose judge did not complete makes no record and is listed in
// `skipped`.
export function testValueOutput(prs, verdicts, instrument) {
  if (!Array.isArray(verdicts) || verdicts.length !== prs.length) {
    throw new Error(`the judge fan-out reported ${Array.isArray(verdicts) ? verdicts.length : "no"} results for ${prs.length} pull requests`);
  }
  const metrics = [];
  const skipped = [];
  for (const [index, pr] of prs.entries()) {
    const verdict = verdicts[index];
    if (verdict?.archon_failed === true) {
      skipped.push({ url: pr.url, error: `${verdict.status}: ${verdict.error}` });
      continue;
    }
    if (!Array.isArray(verdict?.tests)) {
      throw new Error(`the judge's result for ${pr.url} carries no tests`);
    }
    const base = withRuns({ kind: "count", unit: "tests", subject: pr.url, at: pr.merged_at, instrument, instrument_node: JUDGE_NODE }, pr.runs);
    metrics.push({ ...base, name: "sdlc.tests_added", value: verdict.tests.length });
    metrics.push({ ...base, name: "sdlc.tests_unprotective", value: verdict.tests.filter((test) => test.protects === false).length });
  }
  return { metrics, skipped };
}

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

const commands = {
  record: ({ since }) => JSON.stringify(recordOutput(gather(since))),
  merged: ({ since }) => {
    if (!since) {
      throw new Error("missing --since: the window sets how many judge runs start, so it has no default");
    }
    return JSON.stringify(mergedOutput(gather(since)));
  },
  "test-value": ({ prs, verdicts }) => JSON.stringify(testValueOutput(readJson(prs), readJson(verdicts), judgeInstrument(runProcess))),
};

runCli({ url: import.meta.url, name: "metrics", commands });

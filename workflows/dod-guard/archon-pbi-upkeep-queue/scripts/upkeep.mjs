// pbi-upkeep-queue's script nodes. It files the repository's open Dependabot
// alerts as Backlog PBIs on its linked Project, one issue per package and
// manifest, so the pbi queues refine, build and merge each upgrade. No model
// session runs: collect plans from GitHub, file makes the writes, and report
// reads what the run did from files, so it also reports a run whose nodes
// failed.
//
// An alert is tracked once a pbi-upkeep issue carries its marker. The marker
// goes in the issue body, which covers a pass that stopped right after the
// create, and in a comment the queue posts, which stays when refinement
// rewrites the body. An alert marked on any issue, open or closed, is never
// filed again: a person or a queue closed that issue on purpose, and
// dismissing the alert on GitHub is how to drop it for good.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { listComments, postComment, runProcess, TRUSTED_AUTHORS } from "../../archon-pbi/scripts/discoveries.mjs";
import { unlessOffline, waitOutOutage } from "../../archon-shared/scripts/network.mjs";
import { repositoryReady } from "../../archon-pbi/scripts/pbi.mjs";
import { busyWith, liveRuns } from "../../archon-pbi/scripts/queue.mjs";
import {
  createIssue,
  ghJson,
  inBacklog,
  linkedProject,
  pbiIssue,
  readIssueItem,
  replyLine,
} from "../../archon-shared/scripts/backlog.mjs";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { pinnedRoot } from "../../archon-shared/scripts/dod-guard.mjs";
import { readPinProblem } from "../../archon-shared/scripts/dod-guard-copy.mjs";

export const LABEL = "pbi-upkeep";
// The Project Status inBacklog sets and the refine queue takes issues from.
const BACKLOG = "Backlog";
// GitHub's advisory severities, most urgent first.
const SEVERITY = ["critical", "high", "medium", "low"];
const SUMMARY_LIMIT = 200;
const TITLE_MAX = 200;
// ASSUMPTION: a repository files fewer pbi-upkeep issues than one list read
// returns. More stops the run instead of filing what it could not see.
const ISSUE_LIMIT = 1000;
const ACCESS =
  "the run's token needs read access to Dependabot alerts (a classic token: gh auth refresh -s security_events; " +
  "a fine-grained one: Dependabot alerts read), and the repository needs Dependabot alerts turned on";

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const readIfAny = (path) => (existsSync(path) ? readJson(path) : null);
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

const preflightPath = (dir) => join(dir, "preflight.json");
const collectedPath = (dir) => join(dir, "collected.json");
const alertsPath = (dir) => join(dir, "alerts.json");
const appliedPath = (dir) => join(dir, "applied.json");

const alertMarker = (number) => `<!-- pbi-upkeep dependabot:${number} -->`;
const groupMarker = (key) => `<!-- pbi-upkeep group:${key} -->`;
const MARKER = /<!-- pbi-upkeep (?:dependabot:\d+|group:\S+) -->/gu;
const markersIn = (text) => new Set(String(text ?? "").match(MARKER) ?? []);

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
const rank = (severity) => {
  const at = SEVERITY.indexOf(severity);
  return at === -1 ? SEVERITY.length : at;
};
const oneLine = (text, limit) => {
  const line = String(text ?? "").replace(/\s+/gu, " ").trim();
  return line.length > limit ? `${line.slice(0, limit - 3)}...` : line;
};

// One alert from GitHub's REST shape, in the words the issue uses.
export function alertOf(raw) {
  const vulnerability = raw.security_vulnerability ?? {};
  const advisory = raw.security_advisory ?? {};
  const found = vulnerability.package ?? raw.dependency?.package ?? {};
  return {
    number: raw.number,
    ecosystem: String(found.ecosystem ?? "unknown"),
    name: String(found.name ?? "unknown"),
    manifest: String(raw.dependency?.manifest_path ?? ""),
    scope: String(raw.dependency?.scope ?? ""),
    severity: String(advisory.severity ?? vulnerability.severity ?? "unknown"),
    ghsa: String(advisory.ghsa_id ?? ""),
    cve: String(advisory.cve_id ?? ""),
    summary: oneLine(advisory.summary, SUMMARY_LIMIT).replace(/\.$/u, ""),
    vulnerable: String(vulnerability.vulnerable_version_range ?? ""),
    patched: String(vulnerability.first_patched_version?.identifier ?? ""),
    url: String(raw.html_url ?? ""),
    created: String(raw.created_at ?? ""),
  };
}

// Every open alert. A refusal is GitHub's message, never an empty list, so a
// token that cannot read the alerts stops the run instead of reading as a
// repository with none. An advisory GitHub withdrew needs no upgrade.
export function readAlerts(run, repository) {
  const endpoint = `repos/${repository}/dependabot/alerts?state=open&per_page=100`;
  const reply = run("gh", ["api", "--paginate", "--slurp", endpoint]);
  if (reply.status !== 0) {
    throw new Error(`reading ${repository}'s Dependabot alerts failed: ${replyLine(reply)}; ${ACCESS}`);
  }
  return JSON.parse(reply.stdout)
    .flat()
    .filter((raw) => raw?.state === "open" && !raw.security_advisory?.withdrawn_at)
    .map(alertOf);
}

// Every pbi-upkeep issue, open or closed, oldest first, with the markers its
// body and its trusted comments carry, and an open issue's Status on the
// linked Project (null when it has no item there). A stranger's comment never
// marks an alert as tracked, or anyone could hide a security alert from the
// queue. refine-backlog-item keeps labels outside its own scales, so an issue
// this queue filed keeps pbi-upkeep.
export function readFiled(run, repository, project) {
  const args = ["issue", "list", "--repo", repository, "--label", LABEL, "--state", "all"];
  const listed = ghJson(
    run,
    [...args, "--limit", String(ISSUE_LIMIT), "--json", "number,state,body"],
    `listing the issues labelled ${LABEL}`,
  );
  if (listed.length >= ISSUE_LIMIT) {
    throw new Error(`${listed.length} issues carry ${LABEL}, more than one read covers, so some filings could not be seen`);
  }
  return listed
    .sort((a, b) => a.number - b.number)
    .map(({ number, state, body }) => {
      const trusted = listComments(run, repository, number).filter((comment) =>
        TRUSTED_AUTHORS.has(comment?.author_association),
      );
      const open = state === "OPEN";
      return {
        number,
        open,
        status: open ? (readIssueItem(run, { repository, issue: number, project }).item?.status ?? null) : null,
        body: markersIn(body),
        comments: new Set(trusted.flatMap((comment) => [...markersIn(comment.body)])),
      };
    });
}

// One issue per package and manifest: one upgrade fixes every alert on it.
const keyOf = ({ ecosystem, name, manifest }) => [ecosystem, name, manifest].map(encodeURIComponent).join("/");
const topSeverity = (alerts) => [...alerts].sort((a, b) => rank(a.severity) - rank(b.severity))[0].severity;
const oldest = (alerts) => alerts.map(({ created }) => created).sort()[0];

// What a run does, from the open alerts and the issues filed before:
// - repairs: an open issue whose body marks alerts that no queue comment
//   carries, left by a pass that stopped before its comment.
// - actions: each package with an alert no issue marks, most severe first,
//   then oldest, at most `limit`. An open issue that tracks the package and
//   is still in Backlog gets a comment, which its refinement reads. Past
//   Backlog its scope is settled and a comment would go unread, so a new
//   issue is filed that names the open ones (`beside`).
// - stale: alerts still open whose every marking issue is closed. They are
//   reported, never filed again.
export function planUpkeep({ alerts, filed, limit }) {
  const marked = new Map();
  for (const issue of filed) {
    for (const marker of new Set([...issue.body, ...issue.comments])) {
      marked.set(marker, [...(marked.get(marker) ?? []), issue]);
    }
  }
  const repairs = filed
    .filter(({ open }) => open)
    .map((issue) => ({ issue: issue.number, markers: [...issue.body].filter((marker) => !issue.comments.has(marker)) }))
    .filter(({ markers }) => markers.length > 0);
  const stale = alerts
    .map((alert) => ({ alert: alert.number, issues: marked.get(alertMarker(alert.number)) ?? [] }))
    .filter(({ issues }) => issues.length > 0 && issues.every(({ open }) => !open))
    .map(({ alert, issues }) => ({ alert, issues: issues.map(({ number }) => number) }));
  const groups = new Map();
  for (const alert of alerts.filter(({ number }) => !marked.has(alertMarker(number)))) {
    groups.set(keyOf(alert), [...(groups.get(keyOf(alert)) ?? []), alert]);
  }
  const ordered = [...groups]
    .map(([key, members]) => ({ key, alerts: members.sort((a, b) => a.number - b.number) }))
    .sort(
      (a, b) =>
        rank(topSeverity(a.alerts)) - rank(topSeverity(b.alerts)) || oldest(a.alerts).localeCompare(oldest(b.alerts)),
    );
  const actions = ordered.slice(0, limit).map(({ key, alerts: members }) => {
    const tracking = (marked.get(groupMarker(key)) ?? []).filter(({ open }) => open);
    const waiting = tracking.find(({ status }) => status === BACKLOG);
    if (waiting) {
      return { kind: "comment", key, issue: waiting.number, alerts: members };
    }
    const beside = tracking.map(({ number, status }) => ({ issue: number, status }));
    return { kind: "file", key, issue: null, alerts: members, beside };
  });
  return { repairs, actions, stale, waiting: ordered.length };
}

function alertLine(alert) {
  const ids = [alert.ghsa, alert.cve].filter(Boolean).join(", ");
  return [
    `- Alert #${alert.number} (${alert.severity}): ${alert.summary || "no summary"}.`,
    ids && `Advisory ${ids}.`,
    alert.vulnerable && `Vulnerable: ${alert.vulnerable}.`,
    `First patched: ${alert.patched || "none yet"}.`,
    alert.url,
  ]
    .filter(Boolean)
    .join(" ");
}

const packageOf = ({ name, ecosystem, scope, manifest }) =>
  `${name} (${ecosystem}${scope ? `, ${scope} dependency` : ""})${manifest ? ` in \`${manifest}\`` : ""}`;

// Why a package that already has an open issue gets another one.
function besideLine(beside) {
  if (beside.length === 0) {
    return [];
  }
  const named = beside.map(({ issue, status }) => `#${issue} (${status ? `Status ${status}` : "not on the Project"})`);
  const verb = beside.length === 1 ? "covers" : "cover";
  return [
    `${named.join(", ")} already ${verb} earlier alerts on this dependency. Its scope was settled when it left Backlog, so the alerts below get their own issue.`,
    "",
  ];
}

// A new issue, in add-backlog-idea's layout so the refine queue takes it from
// Backlog.
export function issueTextOf({ key, alerts, beside = [] }, runId) {
  const [first] = alerts;
  const count = plural(alerts.length, "Dependabot alert");
  const full = `Upgrade ${first.name}${first.manifest ? ` in ${first.manifest}` : ""}: ${count}, ${topSeverity(alerts)}`;
  const title = full.length <= TITLE_MAX ? full : `Upgrade ${first.name}: ${count}, ${topSeverity(alerts)}`;
  const unpatched = alerts.filter(({ patched }) => patched === "").map(({ number }) => `#${number}`);
  const lines = [
    `# ${title}`,
    groupMarker(key),
    ...alerts.map(({ number }) => alertMarker(number)),
    "## Idea",
    "",
    `Upgrade ${packageOf(first)} to a version that fixes the Dependabot alerts below, and keep the build and tests passing.`,
    "",
    "## Context",
    "",
    `Dependabot reports ${count} on this dependency:`,
    "",
    ...alerts.map(alertLine),
    "",
    ...(unpatched.length > 0 ? [`No patched version exists yet for alert ${unpatched.join(", ")}.`, ""] : []),
    ...besideLine(beside),
    `Filed by pbi-upkeep-queue run \`${runId}\`. The queue reads its \`## Dependabot alerts\` comment on this issue to know which alerts are tracked here, so keep that comment.`,
  ];
  return pbiIssue(lines.join("\n"));
}

function ledger(markers, lines) {
  return ["## Dependabot alerts", "", ...markers, "", ...lines].join("\n");
}

const KEEP = "The queue reads the markers in this comment to know these alerts are tracked here, so keep it.";

const filedLedger = ({ key, alerts }, runId) =>
  ledger(
    [groupMarker(key), ...alerts.map(({ number }) => alertMarker(number))],
    [
      `pbi-upkeep-queue run \`${runId}\` filed this issue for alert ${alerts.map(({ number }) => `#${number}`).join(", ")}.`,
      KEEP,
    ],
  );

const addedLedger = ({ key, alerts }, runId) =>
  ledger(
    [groupMarker(key), ...alerts.map(({ number }) => alertMarker(number))],
    [
      `New Dependabot alerts on ${packageOf(alerts[0])} since this issue was filed:`,
      "",
      ...alerts.map(alertLine),
      "",
      `Added by pbi-upkeep-queue run \`${runId}\`. ${KEEP}`,
    ],
  );

const repairLedger = (markers, runId) =>
  ledger(markers, [
    `pbi-upkeep-queue run \`${runId}\` found these markers only in the issue body, which refinement rewrites, and keeps them here.`,
    KEEP,
  ]);

function ensureLabel(run, repository) {
  const create = ["label", "create", LABEL, "--repo", repository, "--force", "--color", "B60205"];
  const reply = run("gh", [...create, "--description", "Filed by pbi-upkeep-queue from Dependabot alerts"]);
  if (reply.status !== 0) {
    throw new Error(`creating the ${LABEL} label failed: ${replyLine(reply)}`);
  }
}

// Plans again from a fresh read of the filed issues, so a pass that runs
// twice writes nothing twice. Every new issue's text is checked before the
// first write. A new issue is created with its markers in the body, then gets
// the comment that keeps them, then goes to Backlog: the refine queue takes
// only Backlog issues, so the comment is in place before refinement can
// rewrite the body. `done` is filled as each write lands, so a pass that
// stops still says what it wrote.
export function applyUpkeep(run, { repository, alerts, limit, runId, scratch, done }) {
  const project = linkedProject(run, repository);
  const plan = planUpkeep({ alerts, filed: readFiled(run, repository, project), limit });
  const texts = new Map(plan.actions.filter(({ kind }) => kind === "file").map((action) => [action.key, issueTextOf(action, runId)]));
  const broken = [...texts].filter(([, { problem }]) => problem).map(([key, { problem }]) => `${key}: ${problem}`);
  if (broken.length > 0) {
    throw new Error(`nothing was written: ${broken.join("; ")}`);
  }
  for (const { issue, markers } of plan.repairs) {
    postComment(run, { repository, issue, body: repairLedger(markers, runId), scratch });
    if (readIssueItem(run, { repository, issue, project }).item === null) {
      inBacklog(run, { repository, issue, project });
    }
    done.repaired.push(issue);
  }
  if (texts.size > 0) {
    ensureLabel(run, repository);
  }
  for (const action of plan.actions) {
    const numbers = action.alerts.map(({ number }) => number);
    if (action.kind === "comment") {
      postComment(run, { repository, issue: action.issue, body: addedLedger(action, runId), scratch });
      done.commented.push({ key: action.key, issue: action.issue, alerts: numbers });
      continue;
    }
    const { title, body } = texts.get(action.key);
    const what = `filing ${action.key}`;
    const issue = createIssue(run, { repository, title, body, labels: [LABEL], scratch, what });
    postComment(run, { repository, issue, body: filedLedger(action, runId), scratch });
    inBacklog(run, { repository, issue, project });
    done.filed.push({ key: action.key, issue, alerts: numbers });
  }
  return done;
}

// The repository, checked the way every pbi queue checks it, without push
// access: this queue writes only issues and comments. The linked Project and
// the alerts are read here, so a repository the run cannot file for stops
// first. The problem is also written to preflight.json for report. The run
// must hold a dod-guard pin, which its preflight takes first. It runs in the
// repository's own checkout with no worktree: it reads and writes GitHub only,
// so it has nothing to build a worktree for (archon-shared/scripts/worker.mjs).
function preflightCommand({ dir }) {
  mkdirSync(dir, { recursive: true });
  try {
    pinnedRoot();
    const repository = repositoryReady();
    waitOutOutage(() => {
      linkedProject(runProcess, repository);
      readAlerts(runProcess, repository);
    });
    writeJson(preflightPath(dir), { repository, problem: "" });
    return JSON.stringify({ repository });
  } catch (error) {
    writeJson(preflightPath(dir), { repository: "", problem: error.message });
    throw error;
  }
}

const describe = ({ repairs, actions }) =>
  [
    ...actions.map(({ kind, key, issue, alerts, beside = [] }) => {
      const numbers = alerts.map(({ number }) => `#${number}`).join(", ");
      const name = decodeURIComponent(key.split("/")[1]);
      const past = beside.length > 0 ? ` beside ${beside.map(({ issue: open }) => `#${open}`).join(", ")}` : "";
      return kind === "file" ? `file ${name}${past} (alert ${numbers})` : `comment on #${issue} for ${name} (alert ${numbers})`;
    }),
    ...repairs.map(({ issue }) => `keep the markers of #${issue} in a comment`),
  ].join("; ");

function choose({ repository, dir, workflow, preview, max }) {
  const self = process.env.WORKFLOW_ID;
  if (!self) {
    throw new Error("WORKFLOW_ID is not set; Archon sets it for every node of a run");
  }
  const busy = busyWith(liveRuns(process.cwd()), workflow, self);
  if (busy.length > 0) {
    return { state: "busy", count: 0, reason: `${workflow} is already running (${busy.map(({ id }) => id).join(", ")})` };
  }
  const alerts = readAlerts(runProcess, repository);
  const project = linkedProject(runProcess, repository);
  const plan = planUpkeep({ alerts, filed: readFiled(runProcess, repository, project), limit: max });
  const stale = plan.stale.map(({ alert, issues }) => `alert #${alert} (closed ${issues.map((n) => `#${n}`).join(", ")})`);
  const behind = stale.length > 0 ? `; open behind closed issues, so not filed again: ${stale.join(", ")}` : "";
  const count = plan.actions.length + plan.repairs.length;
  if (count === 0) {
    const none = alerts.length === 0 ? "no Dependabot alert is open" : `all ${plural(alerts.length, "open Dependabot alert")} are tracked`;
    return { state: "idle", count: 0, reason: `${none}${behind}` };
  }
  const left = plan.waiting - plan.actions.length;
  const more = left > 0 ? `; ${plural(left, "more package")} wait for the next run` : "";
  if (preview) {
    return { state: "preview", count, reason: `would ${describe(plan)}${more}${behind}` };
  }
  writeJson(alertsPath(dir), { alerts, limit: max });
  return { state: "ready", count, reason: `${describe(plan)}${more}${behind}` };
}

// With --pick-only=true it says what it would file and changes nothing on
// GitHub. The result is also written to collected.json for report.
function collectCommand({ repository, dir, workflow, "pick-only": pickOnly = "false", limit = "10" }) {
  const max = Number(limit);
  if (!Number.isInteger(max) || max < 1) {
    throw new Error(`--limit must be a whole number above 0, not ${limit}`);
  }
  mkdirSync(dir, { recursive: true });
  // A connection lost while it reads ends the tick busy, and the next one waits for it (network.mjs).
  const take = () => choose({ repository, dir, workflow, preview: pickOnly === "true", max });
  const chosen = unlessOffline(take, (reason) => ({ state: "busy", count: 0, reason }));
  writeJson(collectedPath(dir), chosen);
  return JSON.stringify(chosen);
}

const writesOf = ({ filed = [], commented = [], repaired = [] }) => ({ filed, commented, repaired });

function fileCommand({ repository, dir }) {
  const { alerts, limit } = readJson(alertsPath(dir));
  const runId = process.env.WORKFLOW_ID ?? "unknown";
  const done = { filed: [], commented: [], repaired: [], finished: false };
  try {
    applyUpkeep(runProcess, { repository, alerts, limit, runId, scratch: dir, done });
    done.finished = true;
  } finally {
    writeJson(appliedPath(dir), done);
  }
  return JSON.stringify(writesOf(done));
}

// Why the preflight stopped, or "": its own check's problem, or the pin's
// when the pin before it failed, so that the check never ran.
function preflightProblem(dir) {
  const checked = readIfAny(preflightPath(dir));
  const run = process.env.ARTIFACTS_DIR;
  return checked?.problem ?? (run ? readPinProblem(run) : "");
}

// What the run did, from the files the other nodes wrote: a failed node
// leaves no output a later node may read, but its files stay.
function reportCommand({ dir }) {
  const collected = readIfAny(collectedPath(dir));
  const applied = readIfAny(appliedPath(dir));
  const state = collected?.state ?? "failed";
  let reason = collected?.reason ?? (preflightProblem(dir) || "collect did not finish; the run's log says why");
  if (state === "ready" && !applied?.finished) {
    reason = `${reason}; file did not finish, and the next run picks up what is left`;
  }
  return JSON.stringify({ state, reason, ...writesOf(applied ?? {}) }, null, 2);
}

runCli({
  url: import.meta.url,
  name: "upkeep.mjs",
  commands: {
    preflight: preflightCommand,
    collect: collectCommand,
    file: fileCommand,
    report: reportCommand,
  },
});

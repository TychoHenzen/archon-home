// What the repository's Dependabot alerts and the issues filed for them say,
// and what a run does about them: one issue per package and manifest, tracked
// by the markers its body and its queue comment carry.
import { listComments, TRUSTED_AUTHORS } from "../../archon-pbi/scripts/discoveries.mjs";
import { ghJson, readIssueItem, replyLine } from "../../archon-shared/scripts/backlog.mjs";

export const LABEL = "pbi-upkeep";
// The Project Status inBacklog sets and the refine queue takes issues from.
const BACKLOG = "Backlog";
// GitHub's advisory severities, most urgent first.
const SEVERITY = ["critical", "high", "medium", "low"];
const SUMMARY_LIMIT = 200;

// ASSUMPTION: a repository files fewer pbi-upkeep issues than one list read
// returns. More stops the run instead of filing what it could not see.
const ISSUE_LIMIT = 1000;
const ACCESS =
  "the run's token needs read access to Dependabot alerts (a classic token: gh auth refresh -s security_events; " +
  "a fine-grained one: Dependabot alerts read), and the repository needs Dependabot alerts turned on";

export const alertMarker = (number) => `<!-- pbi-upkeep dependabot:${number} -->`;
export const groupMarker = (key) => `<!-- pbi-upkeep group:${key} -->`;
const MARKER = /<!-- pbi-upkeep (?:dependabot:\d+|group:\S+) -->/gu;
const markersIn = (text) => new Set(String(text ?? "").match(MARKER) ?? []);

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

// One group per package and manifest: one upgrade fixes every alert on it. A
// group too big for one issue is filed as parts (parts.mjs), each marked with
// the same group key.
const keyOf = ({ ecosystem, name, manifest }) => [ecosystem, name, manifest].map(encodeURIComponent).join("/");
export const topSeverity = (alerts) => [...alerts].sort((a, b) => rank(a.severity) - rank(b.severity))[0].severity;
// Most severe first, then the lowest alert number: the order a split package's
// alerts are dealt into its parts.
export const bySeverity = (a, b) => rank(a.severity) - rank(b.severity) || a.number - b.number;
const oldest =(alerts) => alerts.map(({ created }) => created).sort()[0];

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

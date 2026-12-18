// The words pbi-upkeep-queue writes on GitHub: a new issue for the alerts of
// one package, and the comment that keeps the markers which say those alerts
// are tracked there.
import { pbiIssue } from "../../archon-shared/scripts/backlog.mjs";
import { alertMarker, groupMarker, topSeverity } from "./alerts.mjs";

const TITLE_MAX = 200;

export const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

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

// The title of one issue. A part of a split set names its alerts and its place
// in the set. A title past TITLE_MAX drops the alert numbers, then the manifest.
function titleOf(alerts, part) {
  const [first] = alerts;
  const count = plural(alerts.length, "Dependabot alert");
  const top = topSeverity(alerts);
  const place = part ? `, part ${part.index} of ${part.total}` : "";
  const numbers = part ? ` (${alerts.map(({ number }) => `#${number}`).join(", ")})` : "";
  const manifest = first.manifest ? ` in ${first.manifest}` : "";
  const tries = [
    `Upgrade ${first.name}${manifest}: ${count}${numbers}, ${top}${place}`,
    `Upgrade ${first.name}${manifest}: ${count}, ${top}${place}`,
    `Upgrade ${first.name}: ${count}, ${top}${place}`,
  ];
  return tries.find(({ length }) => length <= TITLE_MAX) ?? tries.at(-1);
}

// What a part of a split set says about the rest of the set.
function partLines({ index, total, all }, alerts) {
  return [
    `This is part ${index} of ${total}: ${plural(alerts.length, "alert")} of the ${all} that Dependabot reports ` +
      "on this dependency, most severe first.",
    `The other ${all - alerts.length} are in the other parts, which the same run filed with the same title and ` +
      "their own part number. One upgrade of this dependency usually fixes every alert, so once one part is built " +
      "the other parts can be closed.",
    "",
  ];
}

// A new issue, in add-backlog-idea's layout so the refine queue takes it from
// Backlog. `part` is set when a package's alerts are split over several
// issues: {index, total, all}, where `all` counts all the package's alerts.
export function issueTextOf({ key, alerts, beside = [] }, runId, part = null) {
  const [first] = alerts;
  const count = plural(alerts.length, "Dependabot alert");
  const title = titleOf(alerts, part);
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
    ...(part ? partLines(part, alerts) : []),
    `Dependabot reports ${count} on this dependency${part ? " in this part" : ""}:`,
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

export const filedLedger = ({ key, alerts }, runId) =>
  ledger(
    [groupMarker(key), ...alerts.map(({ number }) => alertMarker(number))],
    [
      `pbi-upkeep-queue run \`${runId}\` filed this issue for alert ${alerts.map(({ number }) => `#${number}`).join(", ")}.`,
      KEEP,
    ],
  );

export const addedLedger = ({ key, alerts }, runId) =>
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

export const repairLedger = (markers, runId) =>
  ledger(markers, [
    `pbi-upkeep-queue run \`${runId}\` found these markers only in the issue body, which refinement rewrites, and keeps them here.`,
    KEEP,
  ]);

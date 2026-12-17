// An upkeep issue as github-keeps.mjs reads it (#181): the Keeps line that
// refinement writes for the queue's `## Dependabot alerts` comment, the
// comment as the upkeep queue itself writes it, and gh as proveKeeps calls it.
import { filedLedger } from "../../../archon-pbi-upkeep-queue/scripts/texts.mjs";
import { proveKeeps } from "../github-keeps.mjs";

export const REPOSITORY = "TychoHenzen/archon-home";
export const HEAD = "0123456789abcdef0123456789abcdef01234567";

export const ALERTS =
  "Keeps: the `## Dependabot alerts` comment on this issue stays in place, " +
  "because the upkeep queue reads it to know alerts #1 and #13 are tracked here.";
export const CODE = "Keeps: `readFiled` still returns every issue the queue filed.";
export const MEASURED = "Measured: `node --test` runs in under 300 seconds.";

const ALERT = { name: "qs", ecosystem: "npm", severity: "high", summary: "a flaw", patched: "6.14.1", url: "u" };
export const FILED = { key: "npm/qs/package.json", alerts: [1, 13].map((number) => ({ ...ALERT, number })) };

export const bodyOf = (...lines) =>
  `## Goal\n\nUpgrade qs.\n\n## Acceptance criteria\n\n${lines.map((line) => `- [ ] ${line}`).join("\n")}\n`;

const URL = "https://github.com/TychoHenzen/archon-home/issues/181#issuecomment-5001";

export function comment(body, extra = {}) {
  const made = { id: 5001, html_url: URL, created_at: "2026-12-17T08:00:00Z", user: { login: "pbi-bot" } };
  return { ...made, author_association: "OWNER", body, ...extra };
}

export const ledger = (filed = FILED, extra = {}) => comment(filedLedger(filed, "run-1"), extra);

// gh as proveKeeps calls it: the issue's body, and its comments as one page.
export function fakeRun(body, comments) {
  const seen = [];
  const run = (command, args) => {
    seen.push(args.join(" "));
    const stdout = args[0] === "issue" ? JSON.stringify({ body }) : JSON.stringify([comments]);
    return { status: 0, stdout, stderr: "" };
  };
  return { run, seen };
}

export const prove = (body, comments) =>
  proveKeeps(fakeRun(body, comments).run, { repository: REPOSITORY, issue: 181, head: HEAD });

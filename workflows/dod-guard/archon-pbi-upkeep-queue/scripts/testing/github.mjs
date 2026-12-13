import { readFileSync } from "node:fs";
import process from "node:process";
import { scratch } from "../../../archon-shared/scripts/testing.mjs";
import { LABEL } from "../alerts.mjs";
import { applyUpkeep } from "../file.mjs";

export const raw = (number, { name = "lodash", manifest = "package-lock.json", severity = "high", day = 1, ...rest } = {}) => ({
  number,
  state: "open",
  html_url: `https://github.com/o/r/security/dependabot/${number}`,
  created_at: `2026-01-${String(day).padStart(2, "0")}T00:00:00Z`,
  dependency: { package: { ecosystem: "npm", name }, manifest_path: manifest, scope: "runtime" },
  security_advisory: { ghsa_id: `GHSA-${number}`, cve_id: `CVE-2026-${number}`, summary: `Flaw ${number}.`, severity, withdrawn_at: null },
  security_vulnerability: {
    package: { ecosystem: "npm", name },
    severity,
    vulnerable_version_range: "< 4.17.21",
    first_patched_version: { identifier: "4.17.21" },
  },
  ...rest,
});

const ok = (stdout) => ({ status: 0, stdout: typeof stdout === "string" ? stdout : JSON.stringify(stdout), stderr: "" });
export const refused = (stderr) => ({ status: 1, stdout: "", stderr });
export const PROJECT = { ownerLogin: "o", basePath: "users/o", number: 2, title: "p" };
const FIELDS = [{ id: 2, node_id: "PVTSSF_status", name: "Status", options: [{ id: "aa", name: { raw: "Backlog" } }] }];
export const queueComment = (body, association = "OWNER") => ({ id: 1, author_association: association, body });

// A fake GitHub with issues and their comments. A create adds the issue and a
// comment post adds the comment, so a second pass reads what the first wrote.
// `failComment` refuses the next comment post on that issue once.
export function fakeGitHub({ alerts = [], issues = [], comments = {}, items = {}, failComment = null } = {}) {
  const calls = [];
  const state = { issues: [...issues], comments: structuredClone(comments), failComment };
  const run = (command, args) => {
    const joined = args.join(" ");
    calls.push(command === process.execPath ? `node ${args[0].split(/[\\/]/u).at(-1)}` : joined);
    if (command === process.execPath) {
      return joined.includes("linked-project.mjs") ? ok({ project: PROJECT }) : ok({});
    }
    if (joined.includes("dependabot/alerts")) {
      return ok([alerts]);
    }
    if (joined.startsWith(`issue list --repo o/r --label ${LABEL}`)) {
      return ok(state.issues);
    }
    if (/^api --paginate --slurp repos\/o\/r\/issues\/\d+\/comments/u.test(joined)) {
      return ok([state.comments[Number(/issues\/(\d+)/u.exec(joined)[1])] ?? []]);
    }
    if (joined.startsWith("label create")) {
      return ok("");
    }
    if (joined.startsWith("issue create")) {
      const number = 40 + state.issues.length;
      state.issues.push({ number, state: "OPEN", body: readFileSync(args[args.indexOf("--body-file") + 1], "utf8") });
      return ok(`https://github.com/o/r/issues/${number}\n`);
    }
    if (/^api -X POST repos\/o\/r\/issues\/\d+\/comments/u.test(joined)) {
      const issue = Number(/issues\/(\d+)/u.exec(joined)[1]);
      if (state.failComment === issue) {
        state.failComment = null;
        return refused("HTTP 502");
      }
      const { body } = JSON.parse(readFileSync(args.at(-1), "utf8"));
      state.comments[issue] = [...(state.comments[issue] ?? []), queueComment(body)];
      return ok({ id: 9 });
    }
    if (joined.startsWith("api graphql")) {
      const number = Number(args.at(-1).split("=")[1]);
      const nodes = items[number] ? [{ fullDatabaseId: 7, project: { number: 2, owner: { login: "o" } }, fieldValueByName: { name: items[number] } }] : [];
      return ok({ data: { repository: { issue: { fullDatabaseId: "1", url: "u", projectItems: { nodes, pageInfo: { hasNextPage: false } } } } } });
    }
    if (joined.startsWith("api -X POST users/o/projectsV2")) {
      return ok({ id: 555 });
    }
    if (joined.includes("/fields")) {
      return ok(FIELDS);
    }
    throw new Error(`unexpected call: ${command} ${joined}`);
  };
  return { run, calls, state };
}

export const done = () => ({ filed: [], commented: [], repaired: [] });
export const apply = (gh, t, alerts, limit = 10) =>
  applyUpkeep(gh.run, { repository: "o/r", alerts, limit, runId: "run-1", scratch: scratch(t), done: done() });

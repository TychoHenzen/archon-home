import { readFileSync } from "node:fs";
import process from "node:process";
import { recordOf, renderComment } from "../../../archon-pbi/scripts/discoveries.mjs";

export const record = (title) => recordOf("x.json", JSON.stringify({ title, where: ["src/a.ts:1"], evidence: "e", effect: "none visible" }));
export const recordComment = (id, issue, records, association = "OWNER") => ({
  id,
  author_association: association,
  body: renderComment({ run: `run-${id}`, queue: "build", issue, left: 0, records }),
});
export const decided = { outcome: "drop", issue: null, reason: "fixed", run: "old", sha: "s" };

// The comment refinement posts on an issue it split, and the comment this
// queue posts on an open combined issue for the records it adds there.
const SPLIT = "## Split into separate issues\n\n<!-- pbi-split -->\n\n- #139\n- #140\n";
export const splitComment = (id) => ({ id, author_association: "OWNER", body: SPLIT });
export const trackedComment = (id, refs, item, association = "OWNER") => ({
  id,
  author_association: association,
  body: [
    ...refs.map((ref) => `<!-- pbi-discovery ${ref} -->`),
    item,
    "",
    "Found by #9 (pbi-build-queue run run-9); added by pbi-discovery-queue run `d0`.",
  ].join("\n"),
});
// A body that names the issues it replaces, as refine-spec writes it.
export const supersedes = (numbers) =>
  `Idea.\n\n## Implementation notes\n\n### supersedes\n\n\`\`\`json\n${JSON.stringify(numbers)}\n\`\`\`\n`;

const ok = (stdout) => ({ status: 0, stdout: typeof stdout === "string" ? stdout : JSON.stringify(stdout), stderr: "" });
const PROJECT = { ownerLogin: "o", basePath: "users/o", number: 2, title: "p" };
const FIELDS = [{ id: 2, node_id: "PVTSSF_status", name: "Status", options: [{ id: "aa", name: { raw: "Backlog" } }] }];

// A fake GitHub holding issue comments by issue number, in any repository.
// Edits replace the comment in place, so a later read sees what apply wrote.
// `housekeeping` lists each repository's open combined housekeeping issues,
// `openIssues` each repository's other open issues with their bodies, and
// `labels` the label names of an issue read by number.
export function fakeGitHub({
  comments = {},
  labelled = [],
  states = {},
  earlier = [],
  housekeeping = {},
  openIssues = {},
  labels = {},
} = {}) {
  const calls = [];
  const posted = [];
  const byId = new Map(Object.values(comments).flat().map((comment) => [comment.id, comment]));
  const run = (command, args) => {
    calls.push([command, ...args]);
    const joined = args.join(" ");
    if (command === process.execPath) {
      return joined.includes("linked-project.mjs") ? ok({ project: PROJECT }) : ok({});
    }
    if (/^issue list --repo \S+ --label pbi-discoveries /u.test(joined)) {
      return ok(labelled.map((number) => ({ number })));
    }
    if (/^issue list --repo \S+ --label pbi-housekeeping --state open /u.test(joined)) {
      return ok((housekeeping[args[3]] ?? []).map((number) => ({ number })));
    }
    if (/^issue list --repo \S+ --state open --limit \d+ --json number,body$/u.test(joined)) {
      return ok(openIssues[args[3]] ?? []);
    }
    if (/^issue list --repo \S+ --author/u.test(joined)) {
      return ok(earlier);
    }
    if (joined.startsWith("label create pbi-housekeeping")) {
      return ok("");
    }
    if (joined.startsWith("api --paginate --slurp")) {
      const issue = Number(/issues\/(\d+)\/comments/u.exec(joined)[1]);
      return ok([(comments[issue] ?? []).map(({ id }) => byId.get(id) ?? { id })]);
    }
    if (joined.startsWith("issue view")) {
      return ok({ state: states[args[2]] ?? "OPEN", labels: (labels[args[2]] ?? []).map((name) => ({ name })) });
    }
    if (joined.startsWith("issue create")) {
      return ok(`https://github.com/${args[3]}/issues/40\n`);
    }
    if (joined.startsWith("api -X PATCH")) {
      const id = Number(/comments\/(\d+)/u.exec(joined)[1]);
      byId.set(id, { ...byId.get(id), body: JSON.parse(readFileSync(args.at(-1), "utf8")).body });
      return ok({ id });
    }
    if (joined.startsWith("api -X POST")) {
      if (args.at(-2) === "--input") {
        posted.push({ endpoint: args[3], body: JSON.parse(readFileSync(args.at(-1), "utf8")).body });
      }
      return ok({ id: 1 });
    }
    if (/^api repos\/[\w.-]+\/[\w.-]+\/issues\/comments\/\d+$/u.test(joined)) {
      return ok(byId.get(Number(joined.split("/").at(-1))));
    }
    if (joined.startsWith("api graphql")) {
      const issue = { fullDatabaseId: "1", url: "u", projectItems: { nodes: [], pageInfo: { hasNextPage: false } } };
      return ok({ data: { repository: { issue } } });
    }
    if (joined.includes("/fields")) {
      return ok(FIELDS);
    }
    if (joined.startsWith("issue edit")) {
      return ok("");
    }
    throw new Error(`unexpected call: ${command} ${joined}`);
  };
  const count = (prefix) => calls.filter((call) => call.slice(1).join(" ").startsWith(prefix)).length;
  return { run, calls, posted, count, comment: (id) => byId.get(id) };
}

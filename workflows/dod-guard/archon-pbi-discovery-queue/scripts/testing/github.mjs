import { readFileSync } from "node:fs";
import process from "node:process";

const ok = (stdout) => ({
  status: 0,
  stdout: typeof stdout === "string" ? stdout : JSON.stringify(stdout),
  stderr: "",
});
const PROJECT = { ownerLogin: "o", basePath: "users/o", number: 2, title: "p" };
const FIELDS = [
  { id: 2, node_id: "PVTSSF_status", name: "Status", options: [{ id: "aa", name: { raw: "Backlog" } }] },
];
const bodyOf = (file) => JSON.parse(readFileSync(file, "utf8")).body;

// How the fake answers a call. The first route whose pattern matches the
// call's text (`node ...` for a node script, else the gh arguments) answers
// with `(world, match, args)`, where `match` holds the pattern's groups.
// Order matters where two patterns could match the same call.
const ROUTES = [
  [/^node .*linked-project\.mjs/u, () => ok({ project: PROJECT })],
  [/^node /u, () => ok({})],
  [/^issue list --repo \S+ --label pbi-discoveries /u, ({ labelled }) => ok(labelled.map((number) => ({ number })))],
  [
    /^issue list --repo (\S+) --label pbi-housekeeping --state open /u,
    ({ housekeeping }, [, repo]) => ok((housekeeping[repo] ?? []).map((number) => ({ number }))),
  ],
  [
    /^issue list --repo (\S+) --state open --limit \d+ --json number,body$/u,
    ({ openIssues }, [, repo]) => ok(openIssues[repo] ?? []),
  ],
  [/^issue list --repo \S+ --author/u, ({ earlier }) => ok(earlier)],
  [/^label create pbi-housekeeping/u, () => ok("")],
  [
    /^api --paginate --slurp .*issues\/(\d+)\/comments/u,
    ({ comments, byId }, [, issue]) => ok([(comments[issue] ?? []).map(({ id }) => byId.get(id) ?? { id })]),
  ],
  [
    /^issue view (\d+)/u,
    ({ states, labels }, [, issue]) => {
      const named = (labels[issue] ?? []).map((name) => ({ name }));
      return ok({ state: states[issue] ?? "OPEN", labels: named });
    },
  ],
  [/^issue create --repo (\S+)/u, (world, [, repo]) => ok(`https://github.com/${repo}/issues/40\n`)],
  [
    /^api -X PATCH .*comments\/(\d+)/u,
    ({ byId }, [, id], args) => {
      byId.set(Number(id), { ...byId.get(Number(id)), body: bodyOf(args.at(-1)) });
      return ok({ id: Number(id) });
    },
  ],
  [
    /^api -X POST /u,
    ({ posted }, match, args) => {
      if (args.at(-2) === "--input") {
        posted.push({ endpoint: args[3], body: bodyOf(args.at(-1)) });
      }
      return ok({ id: 1 });
    },
  ],
  [/^api repos\/[\w.-]+\/[\w.-]+\/issues\/comments\/(\d+)$/u, ({ byId }, [, id]) => ok(byId.get(Number(id)))],
  [
    /^api graphql/u,
    () => {
      const issue = { fullDatabaseId: "1", url: "u", projectItems: { nodes: [], pageInfo: { hasNextPage: false } } };
      return ok({ data: { repository: { issue } } });
    },
  ],
  [/\/fields/u, () => ok(FIELDS)],
  [/^issue edit/u, () => ok("")],
];

// A fake GitHub holding issue comments by issue number, in any repository.
// Edits replace the comment in place, so a later read sees what apply wrote.
// `housekeeping` lists each repository's open combined housekeeping issues,
// `openIssues` each repository's other open issues with their bodies, and
// `labels` the label names of an issue read by number.
export function fakeGitHub(options = {}) {
  const world = {
    comments: {},
    labelled: [],
    states: {},
    earlier: [],
    housekeeping: {},
    openIssues: {},
    labels: {},
    ...options,
    posted: [],
  };
  world.byId = new Map(Object.values(world.comments).flat().map((comment) => [comment.id, comment]));
  const calls = [];
  const run = (command, args) => {
    calls.push([command, ...args]);
    const line = command === process.execPath ? `node ${args.join(" ")}` : args.join(" ");
    const route = ROUTES.find(([pattern]) => pattern.test(line));
    if (!route) {
      throw new Error(`unexpected call: ${command} ${args.join(" ")}`);
    }
    return route[1](world, route[0].exec(line), args);
  };
  const count = (prefix) => calls.filter((call) => call.slice(1).join(" ").startsWith(prefix)).length;
  return { run, calls, posted: world.posted, count, comment: (id) => world.byId.get(id) };
}

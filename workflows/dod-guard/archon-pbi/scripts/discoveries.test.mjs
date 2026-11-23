import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { discoveriesOf, publishDiscoveries, recordOf, renderComment } from "./discoveries.mjs";

const RECORD = {
  title: "Retry comment names a removed flag",
  where: ["src/sync.ts:42"],
  evidence: "line 42 says --retries, which cli.ts no longer parses",
  effect: "none visible",
};

const DATA = { run: "run-1", queue: "build", issue: 12, left: 0, records: [{ ...recordOf("a.json", JSON.stringify(RECORD)) }] };
const comment = (body, association = "OWNER", id = 900) => ({ id, body, author_association: association });

test("a record file becomes one record, and a broken one is kept as text", () => {
  assert.deepEqual(recordOf("a.json", JSON.stringify({ ...RECORD, title: "  two\nlines " })), {
    ...RECORD,
    title: "two lines",
    decision: null,
  });
  const broken = recordOf("b.json", "{ not json");
  assert.equal(broken.title, "Unreadable discovery record b.json");
  assert.equal(broken.evidence, "{ not json");
  assert.equal(recordOf("c.json", JSON.stringify({ title: "t", where: "x.ts:1" })).where[0], "x.ts:1");
  assert.equal(recordOf("d.json", JSON.stringify({ title: "t" })).effect, "not stated");
});

test("the comment round-trips through its records block", () => {
  const body = renderComment(DATA);
  assert.match(body, /^## Discoveries\n\n<!-- pbi-discoveries -->\n/u);
  assert.match(body, /1\. \*\*Retry comment names a removed flag\*\*\n {3}Where: `src\/sync\.ts:42`/u);
  assert.match(body, /Decision: waiting for pbi-discovery-queue/u);
  const found = discoveriesOf(comment(body.replaceAll("\n", "\r\n")));
  assert.equal(found.problem, "");
  assert.deepEqual(found.data, { version: 1, ...DATA });
  const decided = { ...DATA, records: [{ ...DATA.records[0], decision: { outcome: "file", issue: 30, reason: "r", run: "d", sha: "s" } }] };
  assert.match(renderComment(decided), /Decision: filed as #30/u);
});

test("only a trusted record comment is read, and a damaged one keeps a problem", () => {
  const body = renderComment(DATA);
  assert.equal(discoveriesOf(comment(body, "NONE")), null);
  assert.equal(discoveriesOf(comment(`quoting it\n${body}`)), null);
  const damaged = discoveriesOf(comment(body.replace('"version": 1', '"version": 2')));
  assert.deepEqual([damaged.data, damaged.problem], [null, "its records block lacks version 1, run or issue"]);
  assert.match(discoveriesOf(comment(body.replace("```json", "```"))).problem, /missing or is not JSON/u);
});

const ok = (stdout) => ({ status: 0, stdout: typeof stdout === "string" ? stdout : JSON.stringify(stdout), stderr: "" });

function fakeGitHub(comments = []) {
  const calls = [];
  const run = (command, args) => {
    calls.push(args);
    const joined = args.join(" ");
    if (joined.startsWith("api --paginate --slurp")) {
      return ok([comments]);
    }
    if (joined.startsWith("api -X POST")) {
      return ok({ id: 901 });
    }
    if (joined.startsWith("label create") || joined.startsWith("issue edit")) {
      return ok("");
    }
    throw new Error(`unexpected call: ${command} ${joined}`);
  };
  return { run, calls };
}

function recordsDir(t, files) {
  const dir = scratch(t, "pbi-discoveries-");
  mkdirSync(join(dir, "discoveries"));
  for (const [name, value] of Object.entries(files)) {
    writeFileSync(join(dir, "discoveries", name), typeof value === "string" ? value : JSON.stringify(value));
  }
  return dir;
}

const publish = (gh, dir) =>
  publishDiscoveries(gh.run, {
    repository: "o/r",
    issue: 12,
    queue: "build",
    runId: "run-1",
    folder: join(dir, "discoveries"),
    scratch: dir,
  });

test("close posts the run's records once on the root and labels it", (t) => {
  const dir = recordsDir(t, { "b.json": RECORD, "a.json": { ...RECORD, title: "First" } });
  const gh = fakeGitHub();
  assert.deepEqual(publish(gh, dir), { discoveries: 2 });
  const post = gh.calls.find((args) => args.includes("POST"));
  assert.deepEqual(post.slice(0, 4), ["api", "-X", "POST", "repos/o/r/issues/12/comments"]);
  const sent = JSON.parse(readFileSync(post.at(-1), "utf8")).body;
  assert.deepEqual(
    discoveriesOf(comment(sent)).data.records.map(({ title }) => title),
    ["First", RECORD.title],
  );
  assert.ok(gh.calls.some((args) => args.join(" ") === "issue edit 12 --repo o/r --add-label pbi-discoveries"));
});

test("a run with no records posts nothing, and a repeated close leaves its comment as it is", (t) => {
  const empty = fakeGitHub();
  assert.deepEqual(publish(empty, scratch(t, "pbi-none-")), { discoveries: 0 });
  assert.equal(empty.calls.length, 0);
  const again = fakeGitHub([comment(renderComment({ ...DATA, run: "run-1" }))]);
  publish(again, recordsDir(t, { "a.json": RECORD }));
  assert.equal(again.calls.filter((args) => args.includes("POST")).length, 0);
  assert.ok(again.calls.some((args) => args[0] === "issue" && args.includes("--add-label")));
});

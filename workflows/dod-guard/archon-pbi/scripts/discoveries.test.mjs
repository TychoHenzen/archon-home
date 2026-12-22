import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { discoveriesOf, listComments, postComment, processRunner, publishDiscoveries, recordOf, renderComment } from "./discoveries.mjs";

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
  const moved = { outcome: "track", issue: 7, repository: "TychoHenzen/archon-home", reason: "r", run: "d", sha: "s" };
  const elsewhere = { ...DATA, records: [{ ...DATA.records[0], decision: moved }] };
  assert.match(renderComment(elsewhere), /Decision: tracked on TychoHenzen\/archon-home#7/u);
  assert.deepEqual(discoveriesOf(comment(renderComment(elsewhere))).data.records[0].decision, moved);
});

// A run with many long records once posted a comment near GitHub's 65,536
// limit; the comment now keeps under 6000 and counts the records it left out.
test("a long record is clipped, a long reason keeps one line, and a full comment counts the rest", (t) => {
  const long = { title: "t".repeat(500), where: Array.from({ length: 9 }, () => "w".repeat(400)), evidence: "e".repeat(4000), effect: "f".repeat(900) };
  const record = recordOf("a.json", JSON.stringify(long));
  assert.deepEqual(
    [record.title.length, record.where.length, record.where[0].length, record.evidence.length, record.effect.length],
    [120, 3, 150, 600, 200],
  );
  const decided = { ...record, decision: { outcome: "drop", issue: null, reason: "r ".repeat(900), run: "d", sha: "s" } };
  const shown = discoveriesOf(comment(renderComment({ ...DATA, records: [decided] }))).data.records[0];
  assert.equal(shown.decision.reason.length, 200);
  const files = Object.fromEntries(Array.from({ length: 6 }, (_, index) => [`${index}.json`, long]));
  const gh = fakeGitHub();
  publish(gh, recordsDir(t, files));
  const sent = JSON.parse(readFileSync(gh.calls.find((args) => args.includes("POST")).at(-1), "utf8")).body;
  assert.ok(sent.length <= 6000, `comment is ${sent.length} characters`);
  const kept = discoveriesOf(comment(sent)).data;
  assert.equal(kept.left, 6 - kept.records.length);
  assert.match(sent, new RegExp(`${kept.left} more did not fit in one comment`, "u"));
  assert.ok(writtenBack(kept).length <= 6000, `with decisions written back it is ${writtenBack(kept).length}`);
});

// The queue writes a decision into every record later; the posted comment
// leaves room for the longest one, so it stays under 6000 after that too.
const writtenBack = (data) => {
  const verdict = { outcome: "drop", issue: null, repository: "o".repeat(39) + "/" + "n".repeat(100), reason: '"\\'.repeat(900), run: "r".repeat(40), sha: "0".repeat(40) };
  return renderComment({ ...data, records: data.records.map((given) => ({ ...given, decision: verdict })) });
};

test("a comment of typical records keeps three, with room for their decisions", (t) => {
  const typical = { ...RECORD, where: ["src/sync.ts:42", "src/cli.ts:10"], evidence: "e".repeat(300), effect: "f".repeat(80) };
  const gh = fakeGitHub();
  publish(gh, recordsDir(t, Object.fromEntries(Array.from({ length: 6 }, (_, index) => [`${index}.json`, typical]))));
  const kept = discoveriesOf(comment(JSON.parse(readFileSync(gh.calls.find((args) => args.includes("POST")).at(-1), "utf8")).body)).data;
  assert.ok(kept.records.length >= 3, `kept ${kept.records.length}`);
  assert.ok(writtenBack(kept).length <= 6000, `with decisions written back it is ${writtenBack(kept).length}`);
});

test("only a trusted record comment is read, and a damaged one keeps a problem", () => {
  const body = renderComment(DATA);
  assert.equal(discoveriesOf(comment(body, "NONE")), null);
  assert.equal(discoveriesOf(comment(`quoting it\n${body}`)), null);
  const damaged = discoveriesOf(comment(body.replace('"version":1', '"version":2')));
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

const TLS_TIMEOUT = { status: 1, stdout: "", stderr: "net/http: TLS handshake timeout\n" };

// processRunner over a spawn that gives `replies` in order, with a pause that only records.
function scriptedRunner(...replies) {
  const calls = [];
  const waits = [];
  const spawn = (command, args) => {
    calls.push([command, ...args]);
    return replies[calls.length - 1];
  };
  return { calls, waits, run: processRunner({ spawn, pauses: [2000, 8000], pause: (milliseconds) => waits.push(milliseconds) }) };
}

test("the shared runner asks gh again after a comment read that timed out", () => {
  const listed = { status: 0, stdout: JSON.stringify([[comment("first")]]), stderr: "" };
  const { calls, waits, run } = scriptedRunner(TLS_TIMEOUT, listed);

  assert.deepEqual(listComments(run, "o/r", 12), [comment("first")]);
  assert.equal(calls.length, 2);
  assert.deepEqual(waits, [2000]);
});

// A post of one comment through `run`, with its scratch folder made under test `t`.
const postNote = (run, t) =>
  postComment(run, { repository: "o/r", issue: 12, body: "a note", scratch: scratch(t, "pbi-post-") });

const NO_MEMORY = { status: 1, stdout: "", stderr: "fatal error: runtime: cannot allocate memory\n" };

test("E1: the shared runner asks gh again after a read that ran out of memory", () => {
  const listed = { status: 0, stdout: JSON.stringify([[comment("first")]]), stderr: "" };
  const { calls, waits, run } = scriptedRunner(NO_MEMORY, listed);

  assert.deepEqual(listComments(run, "o/r", 12), [comment("first")]);
  assert.equal(calls.length, 2);
  assert.deepEqual(waits, [2000]);
});

test("the shared runner posts a comment once, even when gh ran out of memory", (t) => {
  const { calls, waits, run } = scriptedRunner(NO_MEMORY, { status: 0, stdout: "{}", stderr: "" });

  assert.throws(() => postNote(run, t), /commenting on #12 failed/u);
  assert.equal(calls.length, 1);
  assert.deepEqual(waits, []);
});

test("the shared runner posts a comment once, even when the post timed out", (t) => {
  const { calls, waits, run } = scriptedRunner(TLS_TIMEOUT, { status: 0, stdout: "{}", stderr: "" });

  assert.throws(() => postNote(run, t), /commenting on #12 failed/u);
  assert.equal(calls.length, 1);
  assert.deepEqual(waits, []);
});

test("the shared runner runs a command that is not gh once", () => {
  const { calls, run } = scriptedRunner(TLS_TIMEOUT, { status: 0, stdout: "", stderr: "" });

  assert.equal(run("archon", ["workflow", "status", "--json"]), TLS_TIMEOUT);
  assert.equal(calls.length, 1);
});

test("the shared runner caps output at 64 MiB unless asked for more", () => {
  const limits = [];
  const spawn = (_command, _args, { maxBuffer }) => {
    limits.push(maxBuffer);
    return { status: 0, stdout: "", stderr: "" };
  };
  processRunner({ spawn })("archon", ["workflow", "runs"]);
  processRunner({ spawn, maxBuffer: 1000 })("archon", ["workflow", "runs"]);

  assert.deepEqual(limits, [64 * 1024 * 1024, 1000]);
});

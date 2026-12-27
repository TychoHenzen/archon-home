import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import {
  ALERT_AFTER_MS,
  FETCH_EVERY_MS,
  STALE_LOCK_MS,
  TORN,
  alertDue,
  checkOwnCopy,
  fingerprint,
  placesOf,
  releaseLock,
  sync,
  takeLock,
  writesNear,
  writesOf,
} from "./pack-sync.mjs";

const folders = [];
afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

function scratch() {
  const root = mkdtempSync(join(tmpdir(), "pack-sync-"));
  folders.push(root);
  return root;
}

function git(cwd, ...args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

// Files live under workflows/, as the pack does in ~/.archon.
function commit(cwd, file, text) {
  mkdirSync(join(cwd, "workflows"), { recursive: true });
  writeFileSync(join(cwd, "workflows", file), text);
  git(cwd, "add", `workflows/${file}`);
  git(cwd, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", file);
}

// A GitHub stand-in (a bare repository), a home cloned from it on main, and
// a second clone that plays the merge of a pull request.
function setup() {
  const root = scratch();
  const origin = join(root, "origin.git");
  const home = join(root, "home");
  const work = join(root, "work");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(root, "clone", "-q", origin, work);
  git(work, "checkout", "-q", "-b", "main");
  commit(work, "workflow.yaml", "one\n");
  git(work, "push", "-q", "origin", "main");
  git(root, "clone", "-q", "-b", "main", origin, home);
  const merge = (file = "next.yaml") => {
    commit(work, file, "two\n");
    git(work, "push", "-q", "origin", "main");
  };
  return { root, home, work, merge };
}

const clock = (start = Date.parse("2026-12-14T12:00:00Z")) => {
  let now = start;
  const tick = () => now;
  tick.advance = (ms) => {
    now += ms;
  };
  return tick;
};
const quiet = { copy: null, alert: async () => assert.fail("no alert expected") };
const write = (start, end, before, after) =>
  [JSON.stringify({ start, before }), ...(end ? [JSON.stringify({ start, end, after })] : [])].join("\n");

test("a home behind origin's main is fast-forwarded, with the pack's fingerprint recorded on each side", async () => {
  const { home, merge } = setup();
  const before = fingerprint(join(home, "workflows"));
  merge();
  const result = await sync({ home }, { ...quiet, now: clock() });
  assert.equal(result.outcome, "updated");
  assert.equal(result.behind, 1);
  assert.equal(git(home, "rev-parse", "HEAD"), git(home, "rev-parse", "origin/main"));
  const [recorded] = writesOf(readFileSync(placesOf(home).writes, "utf8"), Date.parse("2026-12-14T12:00:00Z"));
  assert.equal(recorded.before, before);
  assert.equal(recorded.after, fingerprint(join(home, "workflows")));
  assert.notEqual(recorded.after, before);
});

test("a home at origin's main is left as it is, and a second run within ten minutes does not fetch", async () => {
  const { home, merge } = setup();
  const now = clock();
  assert.equal((await sync({ home }, { ...quiet, now })).outcome, "current");
  merge();
  now.advance(FETCH_EVERY_MS - 1);
  assert.equal((await sync({ home }, { ...quiet, now })).outcome, "skipped");
  now.advance(1);
  assert.equal((await sync({ home }, { ...quiet, now })).outcome, "updated");
});

test("uncommitted changes to a tracked file stop the update, and the file is untouched", async () => {
  const { home, merge } = setup();
  merge();
  writeFileSync(join(home, "workflows", "workflow.yaml"), "edited by hand\n");
  const result = await sync({ home }, { ...quiet, now: clock() });
  assert.equal(result.outcome, "problem");
  assert.match(result.problem, /uncommitted changes to 1 tracked file\(s\), such as workflows\/workflow\.yaml/u);
  assert.equal(readFileSync(join(home, "workflows", "workflow.yaml"), "utf8"), "edited by hand\n");
});

test("local edits are not a sync block when the live pack already has upstream's tip", async () => {
  const { home, merge } = setup();
  const now = clock();
  const file = join(home, "workflows", "workflow.yaml");
  writeFileSync(file, "edited by hand\n");
  const before = git(home, "rev-parse", "HEAD");
  assert.equal((await sync({ home }, { ...quiet, now })).outcome, "current");
  merge();
  now.advance(FETCH_EVERY_MS);
  assert.equal((await sync({ home }, { ...quiet, now })).outcome, "problem");
  assert.equal(git(home, "rev-parse", "HEAD"), before);
  assert.equal(readFileSync(file, "utf8"), "edited by hand\n");
});

test("a home with a commit origin lacks, or on another branch, is left alone", async () => {
  const { home, merge } = setup();
  merge();
  commit(home, "local.yaml", "mine\n");
  const ahead = await sync({ home }, { ...quiet, now: clock() });
  assert.equal(ahead.outcome, "problem");
  assert.match(ahead.problem, /1 commit\(s\) that origin\/main does not/u);
  git(home, "checkout", "-q", "-b", "side");
  const side = await sync({ home }, { ...quiet, now: clock(Date.parse("2026-12-14T13:00:00Z")) });
  assert.match(side.problem, /on branch side, not main/u);
});

test("a fetch that fails is reported, not thrown, so the queue run goes on", async () => {
  const { home } = setup();
  git(home, "remote", "set-url", "origin", join(home, "..", "missing.git"));
  const result = await sync({ home }, { ...quiet, now: clock() });
  assert.equal(result.outcome, "problem");
  assert.match(result.problem, /could not fetch origin main/u);
});

test("a held lock makes a run skip, and a lock left by a dead run is taken over", async () => {
  const { home, merge } = setup();
  merge();
  const places = placesOf(home);
  mkdirSync(places.state, { recursive: true });
  const held = takeLock(places.lock, Date.now);
  assert.ok(held);
  assert.equal((await sync({ home }, { ...quiet, now: Date.now })).outcome, "skipped");
  const later = () => Date.now() + STALE_LOCK_MS + 60_000;
  assert.equal((await sync({ home }, { ...quiet, now: later })).outcome, "updated");
  assert.equal(existsSync(places.lock), false, "the run that took it over let it go");
});

test("a run lets go of the lock only while the lock is still its own", () => {
  const lock = join(scratch(), "update.lock");
  const first = takeLock(lock, Date.now);
  assert.equal(takeLock(lock, Date.now), null);
  // A minute past the limit, as the test above does: a file's modification time
  // can run a few milliseconds ahead of Date.now(), and on 2026-12-15 a runner
  // that was one millisecond short of the limit did not call the lock stale.
  const late = () => Date.now() + STALE_LOCK_MS + 60_000;
  const second = takeLock(lock, late);
  assert.ok(second && second !== first);
  releaseLock(lock, first);
  assert.equal(existsSync(lock), true, "the first run's release left the second run's lock alone");
  releaseLock(lock, second);
  assert.equal(existsSync(lock), false);
});

test("a pack stuck for two hours alerts the owner once, and again only after eight more", async () => {
  const { home, merge } = setup();
  merge();
  writeFileSync(join(home, "workflows", "workflow.yaml"), "edited\n");
  const now = clock();
  const sent = [];
  const deps = { copy: null, now, alert: async (message) => sent.push(message) };
  await sync({ home }, deps);
  now.advance(ALERT_AFTER_MS);
  await sync({ home }, deps);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /has not been updated from archon-home's main on GitHub since 2026-12-14T12:00:00\.000Z/u);
  now.advance(FETCH_EVERY_MS);
  await sync({ home }, deps);
  assert.equal(sent.length, 1);
  const status = { outcome: "problem", stuckSince: "2026-12-14T00:00:00Z", alertedAt: "2026-12-14T02:00:00Z" };
  assert.equal(alertDue(status, Date.parse("2026-12-14T10:00:00Z")), true);
});

test("an alert that could not start is tried again on the next sync", async () => {
  const { home, merge } = setup();
  merge();
  writeFileSync(join(home, "workflows", "workflow.yaml"), "edited\n");
  const now = clock();
  const sent = [];
  let fail = true;
  const alert = async (message) => {
    if (fail) throw new Error("archon would not start pbi-queue-alert");
    sent.push(message);
  };
  await sync({ home }, { copy: null, now, alert });
  now.advance(ALERT_AFTER_MS);
  const failed = await sync({ home }, { copy: null, now, alert });
  assert.equal(failed.alertError, "archon would not start pbi-queue-alert");
  fail = false;
  now.advance(FETCH_EVERY_MS);
  await sync({ home }, { copy: null, now, alert });
  assert.equal(sent.length, 1);
});

// A frozen copy is a folder of the pack's files with a manifest beside it.
function frozenFrom(home, capturedAt) {
  const copy = join(scratch(), "copy");
  cpSync(join(home, "workflows"), join(copy, "global", "workflows"), { recursive: true });
  return { manifest: { captured_at: capturedAt }, pack: join(copy, "global", "workflows") };
}

test("a copy captured near a write passes when its files match either side of it", () => {
  const { home } = setup();
  const pack = join(home, "workflows");
  const old = fingerprint(pack);
  const copy = frozenFrom(home, "2026-12-14T12:00:30.000Z");
  const now = Date.parse("2026-12-14T13:00:00Z");
  const writesText = write("2026-12-14T12:00:00.000Z", "2026-12-14T12:00:01.000Z", "other", old);
  checkOwnCopy({ copy, writesText, now });
  checkOwnCopy({ copy, writesText: write("2026-12-14T12:00:00.000Z", "2026-12-14T12:00:01.000Z", old, "other"), now });
});

test("a copy captured near a write that matches neither side stops the run", () => {
  const { home } = setup();
  const copy = frozenFrom(home, "2026-12-14T12:00:30.000Z");
  const now = Date.parse("2026-12-14T13:00:00Z");
  const writesText = write("2026-12-14T12:00:00.000Z", "2026-12-14T12:00:01.000Z", "old", "new");
  assert.throws(
    () => checkOwnCopy({ copy, writesText, now }),
    (error) => error.code === TORN && /holds files from both versions/u.test(error.message),
  );
});

test("a copy captured far from every write is not even fingerprinted", () => {
  const writesText = write("2026-12-14T12:00:00.000Z", "2026-12-14T12:00:01.000Z", "old", "new");
  const copy = { manifest: { captured_at: "2026-12-14T12:05:00.000Z" }, pack: "unused" };
  checkOwnCopy({ copy, writesText, now: Date.parse("2026-12-14T13:00:00Z"), print: () => assert.fail("fingerprinted") });
  checkOwnCopy({ copy: null, writesText, now: 0 });
});

test("a write whose run died before recording its end counts as open for ten minutes", () => {
  const writes = writesOf(write("2026-12-14T12:00:00.000Z", null, "old"), Date.parse("2026-12-14T12:30:00Z"));
  assert.equal(writesNear("2026-12-14T12:09:00Z", writes).length, 1);
  assert.equal(writesNear("2026-12-14T12:12:00Z", writes).length, 0);
});

test("a mixed copy stops sync before it fetches or reads the checkout", async () => {
  const { home, merge } = setup();
  merge();
  const places = placesOf(home);
  mkdirSync(places.state, { recursive: true });
  writeFileSync(places.writes, `${write("2026-12-14T12:00:00.000Z", "2026-12-14T12:00:01.000Z", "old", "new")}\n`);
  const before = git(home, "rev-parse", "HEAD");
  const copy = frozenFrom(home, "2026-12-14T12:00:00.500Z");
  const deps = { ...quiet, copy, now: clock(Date.parse("2026-12-14T12:01:00Z")) };
  await assert.rejects(sync({ home }, deps), (error) => error.code === TORN);
  assert.equal(git(home, "rev-parse", "HEAD"), before);
  assert.equal(git(home, "rev-parse", "origin/main"), before, "nothing was fetched");
});

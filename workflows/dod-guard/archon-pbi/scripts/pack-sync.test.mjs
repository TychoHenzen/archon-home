import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { ALERT_AFTER_MS, FETCH_EVERY_MS, TORN, alertDue, checkOwnCopy, placesOf, sync, tornBy, windowsOf } from "./pack-sync.mjs";

const folders = [];
afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

function git(cwd, ...args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function commit(cwd, file, text) {
  writeFileSync(join(cwd, file), text);
  git(cwd, "add", file);
  git(cwd, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", file);
}

// A GitHub stand-in (a bare repository), a home cloned from it on main, and
// a second clone that plays the merge of a pull request.
function setup() {
  const root = mkdtempSync(join(tmpdir(), "pack-sync-"));
  folders.push(root);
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
  return { home, work, merge };
}

const clock = (start = Date.parse("2026-12-14T12:00:00Z")) => {
  let now = start;
  const tick = () => now;
  tick.advance = (ms) => {
    now += ms;
  };
  return tick;
};
const quiet = { manifest: null, alert: async () => assert.fail("no alert expected") };

test("a home behind origin's main is fast-forwarded, and the write is recorded as a window", async () => {
  const { home, merge } = setup();
  merge();
  const result = await sync({ home }, { ...quiet, now: clock() });
  assert.equal(result.outcome, "updated");
  assert.equal(result.behind, 1);
  assert.equal(git(home, "rev-parse", "HEAD"), git(home, "rev-parse", "origin/main"));
  const windows = windowsOf(readFileSync(placesOf(home).windows, "utf8"), Date.parse("2026-12-14T12:00:00Z"));
  assert.equal(windows.length, 1);
  assert.equal(windows[0].to, result.to);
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
  writeFileSync(join(home, "workflow.yaml"), "edited by hand\n");
  const result = await sync({ home }, { ...quiet, now: clock() });
  assert.equal(result.outcome, "problem");
  assert.match(result.problem, /uncommitted changes to 1 tracked file\(s\), such as workflow\.yaml/u);
  assert.equal(readFileSync(join(home, "workflow.yaml"), "utf8"), "edited by hand\n");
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

test("a run finds the lock held by a live sync and skips; a lock left by a dead run is taken over", async () => {
  const { home, merge } = setup();
  merge();
  const places = placesOf(home);
  mkdirSync(places.lock, { recursive: true });
  assert.equal((await sync({ home }, { ...quiet, now: Date.now })).outcome, "skipped");
  const later = () => Date.now() + 11 * 60_000;
  assert.equal((await sync({ home }, { ...quiet, now: later })).outcome, "updated");
});

test("a pack stuck for two hours alerts the owner once, and again only after eight more", async () => {
  const { home, merge } = setup();
  merge();
  writeFileSync(join(home, "workflow.yaml"), "edited\n");
  const now = clock();
  const sent = [];
  const deps = { manifest: null, now, alert: async (message) => sent.push(message) };
  await sync({ home }, deps);
  now.advance(ALERT_AFTER_MS);
  await sync({ home }, deps);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /has not been updated from archon-home's main on GitHub since 2026-12-14T12:00:00\.000Z/u);
  now.advance(FETCH_EVERY_MS);
  await sync({ home }, deps);
  assert.equal(sent.length, 1);
  assert.equal(alertDue({ outcome: "problem", stuckSince: "2026-12-14T00:00:00Z", alertedAt: "2026-12-14T02:00:00Z" }, Date.parse("2026-12-14T10:00:00Z")), true);
});

test("a run whose copy was captured during a write window stops; one captured outside it goes on", () => {
  const windowsText = [
    JSON.stringify({ start: "2026-12-14T12:00:00.000Z", from: "a", to: "b" }),
    JSON.stringify({ start: "2026-12-14T12:00:00.000Z", end: "2026-12-14T12:00:01.000Z" }),
  ].join("\n");
  const now = Date.parse("2026-12-14T13:00:00Z");
  assert.throws(
    () => checkOwnCopy({ manifest: { captured_at: "2026-12-14T12:00:30.000Z" }, windowsText, now }),
    (error) => error.code === TORN && /may hold files from both versions/u.test(error.message),
  );
  checkOwnCopy({ manifest: { captured_at: "2026-12-14T12:05:00.000Z" }, windowsText, now });
  checkOwnCopy({ manifest: null, windowsText, now });
});

test("a window whose run died before writing its end counts as open for ten minutes", () => {
  const windows = windowsOf(JSON.stringify({ start: "2026-12-14T12:00:00.000Z" }), Date.parse("2026-12-14T12:30:00Z"));
  assert.ok(tornBy("2026-12-14T12:09:00Z", windows));
  assert.equal(tornBy("2026-12-14T12:12:00Z", windows), null);
});

test("a torn copy stops sync before it fetches or reads the checkout", async () => {
  const { home, merge } = setup();
  merge();
  const places = placesOf(home);
  mkdirSync(places.state, { recursive: true });
  writeFileSync(places.windows, `${JSON.stringify({ start: "2026-12-14T12:00:00.000Z" })}\n`);
  const before = git(home, "rev-parse", "HEAD");
  const deps = { ...quiet, manifest: { captured_at: "2026-12-14T12:00:00.500Z" }, now: clock(Date.parse("2026-12-14T12:01:00Z")) };
  await assert.rejects(sync({ home }, deps), (error) => error.code === TORN);
  assert.equal(git(home, "rev-parse", "HEAD"), before);
  assert.equal(git(home, "rev-parse", "origin/main"), before, "nothing was fetched");
});

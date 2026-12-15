// The queues' own copy of dod-guard (#74): each run reads GitHub's master as
// it was when the run started, a run keeps its export to its end, a copy that
// cannot be brought to master stops the run with the one command that
// updates it, and the owner's own checkout is never touched.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  PIN_FILE,
  pinRun,
  placesOf,
  pruneExports,
  readPin,
  readPinProblem,
} from "./dod-guard-copy.mjs";
import { commitAll, git, initRepo, scratch } from "./testing.mjs";

const COPY_SCRIPT = fileURLToPath(new URL("./dod-guard-copy.mjs", import.meta.url));
const RESOLVER = new URL("./dod-guard.mjs", import.meta.url).href;
const FIX = "plugins/dod-guard/lib/fix.mjs";

// Commits version `n` of dod-guard's lib/fix.mjs on the fake GitHub's master,
// the way a merged dod-guard pull request lands there.
function merge(github, n) {
  writeFileSync(join(github, FIX), `export const version = ${n};\n`);
  commitAll(github, `fix version ${n}`);
  return git(github, ["rev-parse", "HEAD"]);
}

// A repository standing in for dod-guard on GitHub, its master at version 1,
// and a home folder for the queues' copy.
function setup(t) {
  const github = initRepo(t, "github-dod-guard-");
  git(github, ["symbolic-ref", "HEAD", "refs/heads/master"]);
  mkdirSync(join(github, "plugins", "dod-guard", "lib"), { recursive: true });
  writeFileSync(join(github, "README.md"), "dod-guard\n");
  merge(github, 1);
  const home = scratch(t, "queue-dod-guard-");
  return { github, home, clone: placesOf(home).clone };
}

const fixIn = (root) => readFileSync(join(root, "lib", "fix.mjs"), "utf8");

// Commits a file only the queue copy has, and returns that commit.
function commitInCopy(clone) {
  git(clone, ["config", "user.name", "t"]);
  git(clone, ["config", "user.email", "t@example.invalid"]);
  writeFileSync(join(clone, "local.txt"), "mine\n");
  commitAll(clone, "a commit only the copy has");
  return git(clone, ["rev-parse", "HEAD"]);
}

// What a script of the run whose folder is `dir` resolves: dod-guard.mjs's
// root and the version of lib/fix.mjs it imports from there, read in a fresh
// node the way Archon starts every bash node, with ARTIFACTS_DIR set.
function seenBy(dir) {
  const code = `const m = await import(${JSON.stringify(RESOLVER)});
const fix = await m.importDodGuard("lib", "fix.mjs");
console.log(JSON.stringify({ root: m.DOD_GUARD, version: fix.version }));`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    env: { ...process.env, ARTIFACTS_DIR: dir },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("E1: a run that starts after a dod-guard merge reads the merged files, with no manual pull", (t) => {
  const { github, home, clone } = setup(t);
  const first = scratch(t, "run-a-");
  pinRun({ dir: first, home, url: github });
  const merged = merge(github, 2);
  const next = scratch(t, "run-b-");
  const pin = pinRun({ dir: next, home, url: github });
  assert.equal(pin.commit, merged);
  assert.match(fixIn(pin.root), /version = 2/u);
  assert.equal(git(clone, ["rev-parse", "HEAD"]), merged, "the queue copy itself was fast-forwarded");
  assert.deepEqual(seenBy(next), { root: pin.root, version: 2 });
});

test("Keeps: a run that is already going reads what it started with after a later run takes a newer master", (t) => {
  const { github, home } = setup(t);
  const going = scratch(t, "run-going-");
  const started = pinRun({ dir: going, home, url: github });
  merge(github, 2);
  const later = pinRun({ dir: scratch(t, "run-later-"), home, url: github });
  assert.notEqual(later.root, started.root);
  assert.match(fixIn(started.root), /version = 1/u);
  assert.deepEqual(seenBy(going), { root: started.root, version: 1 });
  // Archon running the going run's preflight again keeps its pin too.
  assert.deepEqual(pinRun({ dir: going, home, url: github }), started);
});

test("E2: a copy holding a commit GitHub's master lacks stops the run, says how to update it, and keeps the commit", (t) => {
  const { github, home, clone } = setup(t);
  pinRun({ dir: scratch(t, "run-a-"), home, url: github });
  const kept = commitInCopy(clone);
  for (let n = 2; n <= 9; n += 1) {
    merge(github, n);
  }
  const dir = scratch(t, "run-b-");
  const command = `git -C "${clone}" checkout -f -B master origin/master`;
  assert.throws(
    () => pinRun({ dir, home, url: github }),
    (error) => {
      assert.ok(error.message.includes(`queue copy at ${clone}`), error.message);
      assert.match(error.message, /8 commits behind dod-guard's master on GitHub/u);
      assert.match(error.message, /holds 1 commit that GitHub's master does not have/u);
      assert.match(error.message, /stopped before any session/u);
      assert.ok(error.message.endsWith(`run: ${command}`), error.message);
      return true;
    },
  );
  assert.equal(git(clone, ["rev-parse", "HEAD"]), kept, "the commit in the copy is still there");
  assert.equal(existsSync(join(dir, PIN_FILE)), false, "the run has no pin, so its preflight fails");
  // The one command the message names brings the copy up to date.
  const ran = spawnSync("git", ["-C", clone, "checkout", "-f", "-B", "master", "origin/master"], { encoding: "utf8" });
  assert.equal(ran.status, 0, ran.stderr);
  assert.match(fixIn(pinRun({ dir, home, url: github }).root), /version = 9/u);
  assert.equal(readPinProblem(dir), "", "the pin that worked cleared it");
});

test("E2: a copy on another branch or with uncommitted changes stops the run and keeps both", (t) => {
  const { github, home, clone } = setup(t);
  pinRun({ dir: scratch(t, "run-a-"), home, url: github });
  git(clone, ["switch", "-q", "-c", "experiment"]);
  writeFileSync(join(clone, "README.md"), "edited\n");
  merge(github, 2);
  assert.throws(
    () => pinRun({ dir: scratch(t, "run-b-"), home, url: github }),
    /1 commit behind .*it is on branch experiment, not master; it has uncommitted changes to 1 file\./u,
  );
  assert.equal(git(clone, ["branch", "--show-current"]), "experiment");
  assert.equal(readFileSync(join(clone, "README.md"), "utf8"), "edited\n");
});

test("a run that cannot read GitHub stops and quotes git's reason, leaving the copy as it was", (t) => {
  const { github, home, clone } = setup(t);
  const before = pinRun({ dir: scratch(t, "run-a-"), home, url: github });
  git(clone, ["remote", "set-url", "origin", join(github, "gone")]);
  const dir = scratch(t, "run-b-");
  assert.throws(
    () => pinRun({ dir, home, url: github }),
    /^Error: dod-guard's master on GitHub could not be read, so this run stopped before any session .*git said: .+/u,
  );
  assert.equal(git(clone, ["rev-parse", "HEAD"]), before.commit);
  assert.equal(readPin(dir), null);
  const problem = readPinProblem(dir);
  assert.match(problem, /^dod-guard's master on GitHub could not be read/u);
  const fresh = scratch(t, "queue-dod-guard-");
  assert.throws(() => pinRun({ dir, home: fresh, url: join(github, "gone") }), /could not be read.*git said: /u);
  assert.equal(existsSync(placesOf(fresh).clone), false, "a failed first clone leaves no copy behind");
});

test("Keeps: queue runs leave the owner's dod-guard checkout's branch, changes and stashes as they were", (t) => {
  const { github, home } = setup(t);
  const owner = scratch(t, "owner-dod-guard-");
  git(owner, ["clone", "-q", github, "."]);
  git(owner, ["config", "user.name", "t"]);
  git(owner, ["config", "user.email", "t@example.invalid"]);
  git(owner, ["switch", "-q", "-c", "feature"]);
  writeFileSync(join(owner, "README.md"), "stashed\n");
  git(owner, ["stash", "push", "-q", "-m", "owner's stash"]);
  writeFileSync(join(owner, "README.md"), "uncommitted\n");
  const state = () => ({
    head: git(owner, ["rev-parse", "HEAD"]),
    branch: git(owner, ["branch", "--show-current"]),
    status: git(owner, ["status", "--porcelain"]),
    stashes: git(owner, ["stash", "list"]),
  });
  const before = state();
  pinRun({ dir: scratch(t, "run-a-"), home, url: github });
  merge(github, 2);
  const pin = pinRun({ dir: scratch(t, "run-b-"), home, url: github });
  assert.deepEqual(state(), before);
  assert.equal(readFileSync(join(owner, "README.md"), "utf8"), "uncommitted\n");
  assert.ok(!pin.root.startsWith(owner.replaceAll("\\", "/")), pin.root);
});

test("runs that start together all pin the same master, one update at a time", async (t) => {
  const { github, home } = setup(t);
  const merged = merge(github, 2);
  const dirs = [0, 1, 2].map((n) => scratch(t, `run-${n}-`));
  const exits = await Promise.all(
    dirs.map(
      (dir) =>
        new Promise((done) => {
          const child = spawn(process.execPath, [COPY_SCRIPT, "pin", `--dir=${dir}`, `--home=${home}`, `--url=${github}`]);
          let err = "";
          child.stderr.on("data", (chunk) => {
            err += chunk;
          });
          child.on("close", (code) => done({ code, err }));
        }),
    ),
  );
  for (const { code, err } of exits) {
    assert.equal(code, 0, err);
  }
  for (const dir of dirs) {
    assert.equal(readPin(dir).commit, merged);
  }
});

test("pruneExports removes exports no run started on for two weeks and stale leftovers, and keeps the rest", (t) => {
  const commits = scratch(t, "commits-");
  const now = Date.now();
  const make = (name, ageMs) => {
    mkdirSync(join(commits, name));
    const at = new Date(now - ageMs);
    utimesSync(join(commits, name), at, at);
  };
  const day = 24 * 3_600_000;
  make("aaaaaaaaaaaa", 20 * day);
  make("bbbbbbbbbbbb", 2 * day);
  make("cccccccccccc", 30 * day);
  make(".tmp-dddddddddddd-1", 2 * 3_600_000);
  make(".tmp-eeeeeeeeeeee-2", 60_000);
  const removed = pruneExports({ commits, keep: "cccccccccccc", now });
  assert.deepEqual(removed.sort(), [".tmp-dddddddddddd-1", "aaaaaaaaaaaa"]);
  for (const kept of ["bbbbbbbbbbbb", "cccccccccccc", ".tmp-eeeeeeeeeeee-2"]) {
    assert.ok(existsSync(join(commits, kept)), kept);
  }
});

test("E2: a fast-forward git refuses stops the run and keeps the copy", (t) => {
  const { github, home, clone } = setup(t);
  const first = pinRun({ dir: scratch(t, "run-a-"), home, url: github });
  writeFileSync(join(github, "new.txt"), "master's\n");
  merge(github, 2);
  writeFileSync(join(clone, "new.txt"), "the copy's own\n");
  const dir = scratch(t, "run-b-");
  assert.throws(
    () => pinRun({ dir, home, url: github }),
    /1 commit behind .*git refused the fast-forward: .*To update it/u,
  );
  assert.equal(git(clone, ["rev-parse", "HEAD"]), first.commit);
  const kept = readFileSync(join(clone, "new.txt"), "utf8");
  assert.equal(kept, "the copy's own\n");
  assert.equal(readPin(dir), null);
});

test("E2: a folder in the copy's place that is no clone stops the run", (t) => {
  const { github, home, clone } = setup(t);
  mkdirSync(clone, { recursive: true });
  writeFileSync(join(clone, "notes.txt"), "mine\n");
  const dir = scratch(t, "run-");
  assert.throws(
    () => pinRun({ dir, home, url: github }),
    /copy at .+ is not a git clone, .*: rm -rf "/u,
  );
  assert.equal(readFileSync(join(clone, "notes.txt"), "utf8"), "mine\n");
  assert.equal(readPin(dir), null);
});

test("E2: a copy ahead of master but not behind it stops the run", (t) => {
  const { github, home, clone } = setup(t);
  pinRun({ dir: scratch(t, "run-a-"), home, url: github });
  const kept = commitInCopy(clone);
  assert.throws(
    () => pinRun({ dir: scratch(t, "run-b-"), home, url: github }),
    /is not behind .* but does not match it, .*holds 1 commit/u,
  );
  assert.equal(git(clone, ["rev-parse", "HEAD"]), kept);
});

test("a master with no dod-guard plugin to export stops the run", (t) => {
  const { github, home } = setup(t);
  git(github, ["rm", "-r", "-q", "plugins"]);
  commitAll(github, "drop the plugin");
  const dir = scratch(t, "run-");
  assert.throws(
    () => pinRun({ dir, home, url: github }),
    /^Error: exporting dod-guard [0-9a-f]{40} from .+ failed: ./u,
  );
  assert.equal(readPin(dir), null);
  const left = readdirSync(placesOf(home).commits);
  assert.deepEqual(left, [], "no export and no half-made one");
});

test("a run that starts in an outage waits, with the lock free, and then takes its pin", (t) => {
  const { github, home } = setup(t);
  const dir = scratch(t, "run-outage-");
  const gone = "https://host.invalid/dod-guard.git";
  const { lock } = placesOf(home);
  let pauses = 0;
  const stop = new Error("the test ends the wait");
  const pause = () => {
    pauses += 1;
    assert.equal(existsSync(lock), false);
    if (pauses === 2) {
      throw stop;
    }
  };
  const say = () => {};
  assert.throws(() => pinRun({ dir, home, url: gone, outage: { pause, say } }), stop);
  assert.equal(pauses, 2);
  assert.equal(readPin(dir), null);
  assert.ok(existsSync(pinRun({ dir, home, url: github }).root));
});

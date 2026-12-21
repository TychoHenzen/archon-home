// #227: the Linux check of who holds a lock, against a stand-in /proc, so it
// runs on any platform. A git process of another user hides its open files,
// and a lock that such a process may hold is never removed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { procHolds } from "./lock-holders.mjs";

const LOCK = "/repo/.git/index.lock";

const failure = (code) => Object.assign(new Error(code), { code });

// One process: `fds` maps each descriptor to its target, or is the error code
// that listing them gives, and `comm` is the program's name.
function fakeProc({ fds = {}, comm = "node", target = LOCK }) {
  return {
    realpathSync: () => {
      if (target === null) {
        throw failure("ENOENT");
      }
      return target;
    },
    readdirSync: (dir) => {
      if (dir === "/proc") {
        return ["42", "self"];
      }
      if (typeof fds === "string") {
        throw failure(fds);
      }
      return Object.keys(fds);
    },
    readlinkSync: (path) => {
      const link = fds[path.split("/").at(-1)];
      if (link === null) {
        throw failure("ENOENT");
      }
      return link;
    },
    readFileSync: () => `${comm}\n`,
  };
}

const CASES = [
  ["a process that has the lock open holds it", { fds: { 3: LOCK } }, true],
  ["a process with other files open does not", { fds: { 3: "/tmp/x" } }, false],
  ["a descriptor that closed meanwhile does not hide the lock", { fds: { 3: null, 4: LOCK } }, true],
  ["another user's git process counts as holding", { fds: "EACCES", comm: "git" }, true],
  ["another user's git helper counts as holding", { fds: "EACCES", comm: "git-remote-http" }, true],
  ["another user's other process does not", { fds: "EACCES", comm: "gitea" }, false],
  ["a process that ended meanwhile does not", { fds: "ENOENT", comm: "git" }, false],
  ["a lock that is gone by now counts as held", { target: null }, true],
];

for (const [name, proc, held] of CASES) {
  test(name, () => {
    assert.equal(procHolds(LOCK, fakeProc(proc)), held);
  });
}

import assert from "node:assert/strict";
import { test } from "node:test";
import { git } from "../../archon-shared/scripts/testing.mjs";
import { guardedIdentity, projectOf } from "./pack-identity.mjs";
import { issueBranch } from "./testing/origin.mjs";

const target = "codex/3-pack-change";
const repository = "TychoHenzen/odd-assembly";
const url = "https://github.com/TychoHenzen/odd-assembly.git";

test("verified GitHub HTTPS, SSH and username URL variants identify Odd Assembly", () => {
  for (const candidate of [
    url, "ssh://git@GitHub.com.:22/TychoHenzen/Odd-Assembly.git",
    "git@github.com:tychohenzen/odd-assembly.git",
    "https://automation@github.com/TychoHenzen/odd-assembly/",
  ]) assert.equal(projectOf(candidate), repository.toLowerCase());
  assert.equal(projectOf("https://github.com.invalid/tychohenzen/odd-assembly"), "");
});

test("production scope refuses pushurl or rewrites that point somewhere else", (t) => {
  const { repo } = issueBranch(t, target);
  git(repo, ["remote", "set-url", "origin", url]);
  assert.deepEqual(guardedIdentity(repo, { target, repository }), { read: url, write: url });
  git(repo, ["config", "url.https://github.com/elsewhere/pack.git.pushInsteadOf", url]);
  assert.throws(() => guardedIdentity(repo, { target, repository }), /verified GitHub push URL/u);
  git(repo, ["config", "remote.origin.pushurl", "https://github.com/elsewhere/pack.git"]);
  assert.throws(() => guardedIdentity(repo, { target }), /verified GitHub push URL/u);
  assert.equal(guardedIdentity(repo, { target: "kept/3-saved", repository }), null);
});

test("genuine other repo unaffected, but verified Odd may not use its remote", (t) => {
  const { repo } = issueBranch(t, target);
  git(repo, ["remote", "set-url", "origin", "https://github.com/TychoHenzen/unrelated.git"]);
  assert.equal(guardedIdentity(repo, { target, repository: "TychoHenzen/unrelated" }), null);
  assert.throws(() => guardedIdentity(repo, { target, repository }), /verified GitHub read URL/u);
});

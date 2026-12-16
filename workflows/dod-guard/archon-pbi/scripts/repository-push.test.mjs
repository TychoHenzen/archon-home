import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { commitAll, git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { pushFailure, pushProblem, repositoryProblem } from "./repository.mjs";

test("repositoryProblem tells a folder with no remote apart from a token that cannot see the repository", () => {
  assert.match(
    repositoryProblem({ repo: "C:/r", remotes: [], said: "no git remotes found" }),
    /C:\/r has no git remote, so it is not a checkout of a GitHub repository/u,
  );
  const unseen = repositoryProblem({ repo: "C:/r", remotes: ["origin"], said: "Could not resolve to a Repository" });
  assert.match(unseen, /gh cannot read the repository behind C:\/r's remote \(gh repo view: Could not resolve/u);
  assert.match(unseen, /GH_TOKEN when it is set, needs access/u);
});

test("pushProblem passes a remote that accepts the push and names one that refuses it", (t) => {
  const repo = initRepo(t, "pbi-push-");
  writeFileSync(join(repo, "a.txt"), "a\n");
  commitAll(repo);
  const bare = join(scratch(t, "pbi-bare-"), "remote.git");
  git(repo, ["init", "-q", "--bare", bare]);
  git(repo, ["remote", "add", "origin", bare]);
  assert.equal(pushProblem(repo), "");
  git(repo, ["remote", "set-url", "origin", join(bare, "missing.git")]);
  assert.match(pushProblem(repo), /cannot push to origin \(git push --dry-run: /u);
});

const TOKEN_ADVICE = "give that token write access to the repository's contents";
const GITCONFIG_WARNING = "warning: unable to access '/home/runner/.gitconfig': Permission denied";
const failedPush = (...lines) => ({ status: 128, stderr: `${lines.join("\n")}\n` });

test("E1: a trial push that fails after a .gitconfig warning quotes the error and spares the token", () => {
  const unresolved =
    "fatal: unable to access 'https://github.com/TychoHenzen/archon-home.git/': Could not resolve host: github.com";
  assert.equal(
    pushFailure("origin", failedPush(GITCONFIG_WARNING, unresolved)),
    `this run cannot push to origin (git push --dry-run: ${unresolved}); git's output shows no refusal of the token, ` +
      "so the failure came from git on this machine or the network, not from the token's access",
  );
});

test("E1: a trial push that an unreadable global git config stops names git's error, not the token", (t) => {
  const repo = initRepo(t, "pbi-push-config-");
  writeFileSync(join(repo, "a.txt"), "a\n");
  commitAll(repo);
  const bare = join(scratch(t, "pbi-bare-"), "remote.git");
  git(repo, ["init", "-q", "--bare", bare]);
  git(repo, ["remote", "add", "origin", bare]);
  // A folder where git expects its global config file is one it cannot read.
  const env = { ...process.env, GIT_CONFIG_GLOBAL: scratch(t, "pbi-gitconfig-") };

  const said = pushProblem(repo, { env });
  assert.match(said, /^this run cannot push to origin \(git push --dry-run: fatal: /u);
  assert.doesNotMatch(said, /token this run uses|write access/u);
});

test("E2: a trial push refused with 403 behind a warning quotes the refusal and keeps the token advice", () => {
  const permission = "remote: Permission to TychoHenzen/archon-home.git denied to archon-bot.";
  const forbidden =
    "fatal: unable to access 'https://github.com/TychoHenzen/archon-home.git/': The requested URL returned error: 403";
  assert.equal(
    pushFailure("origin", failedPush(GITCONFIG_WARNING, permission, forbidden)),
    `the GitHub token this run uses cannot push to origin (git push --dry-run: ${permission}); ${TOKEN_ADVICE}`,
  );
});

test("a refusal with no warning gives the token advice word for word, whichever way the remote refuses", () => {
  const refusals = [
    "remote: Permission to o/r.git denied to bot.",
    "fatal: unable to access 'https://github.com/o/r.git/': The requested URL returned error: 403",
    "fatal: unable to access 'https://github.com/o/r.git/': The requested URL returned error: 401",
    "error: RPC failed; HTTP 403 curl 22 The requested URL returned error: 403",
    "fatal: Authentication failed for 'https://github.com/o/r.git/'",
  ];
  for (const refusal of refusals) {
    assert.equal(
      pushFailure("origin", { status: 128, stderr: `${refusal}\r\nfatal: the second line\r\n` }),
      `the GitHub token this run uses cannot push to origin (git push --dry-run: ${refusal}); ${TOKEN_ADVICE}`,
    );
  }
});

test("a trial push that printed only warnings quotes the first of them", () => {
  const said = pushFailure("upstream", failedPush(GITCONFIG_WARNING, "warning: a second warning"));
  assert.match(said, /^this run cannot push to upstream \(git push --dry-run: warning: unable to access '\/home/u);
  assert.match(pushFailure("origin", { status: 1, stderr: "" }), /\(git push --dry-run: exit 1\)/u);
});

import { git } from "./refs.mjs";

const ODD = "tychohenzen/odd-assembly";
const SCP = /^git@github\.com\.?:(.+)$/iu;

export function projectOf(remote) {
  const scp = remote.match(SCP);
  if (scp) return slug(scp[1]);
  try {
    const url = new URL(remote);
    if (!["https:", "ssh:"].includes(url.protocol)) return "";
    if (!/^github\.com\.?$/iu.test(url.hostname)) return "";
    return slug(url.pathname);
  } catch {
    return "";
  }
}

function slug(path) {
  return path.replace(/^\/+|\/+$/gu, "").replace(/\.git$/iu, "").toLowerCase();
}

function urls(repo, ...flags) {
  return git(repo, ["remote", "get-url", ...flags, "--all", "origin"]).split(/\r?\n/u);
}

export function guardedIdentity(repo, { target, repository = "" }) {
  if (!/^codex\/\d+-/u.test(target)) return null;
  const named = repository.toLowerCase();
  const raw = git(repo, ["config", "--get-all", "remote.origin.url"]).split(/\r?\n/u);
  const read = urls(repo);
  const write = urls(repo, "--push");
  const projects = [...raw, ...read, ...write].map(projectOf);
  if (named !== ODD && !projects.includes(ODD)) return null;
  return requireOddOrigin({ named, read, write });
}

function requireOddOrigin({ named, read, write }) {
  if (named && named !== ODD) throw new Error("Odd Assembly origin contradicts the selected workflow repository");
  if (!singleOdd(read) || !singleOdd(write)) {
    throw new Error("Odd Assembly requires one verified GitHub read URL and one verified GitHub push URL");
  }
  return { read: read[0], write: write[0] };
}

function singleOdd(urls) {
  return urls.length === 1 && projectOf(urls[0]) === ODD;
}

export function sameIdentity(repo, selection, initial) {
  const current = guardedIdentity(repo, selection);
  if (current?.write !== initial.write || current?.read !== initial.read) {
    throw new Error("Odd Assembly effective origin changed during verification; no push made");
  }
}

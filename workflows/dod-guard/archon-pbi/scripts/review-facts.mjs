// Review prep's Git facts. Investigators read files and run no Git, so prep
// works out the Git facts a review question may need, once, and writes them
// one per line to git-facts.txt in the review directory. dod-guard's answers
// and pending accept a citation of that exact file when given --facts, and
// citeFlags refuses it once it no longer matches the hash prep recorded.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { at, git, readJson } from "./review-io.mjs";
import { oneLine } from "./review-steps.mjs";

// ASSUMPTION: these caps hold a normal pull request whole. Past one, the file
// says how many entries it left out, so a question that needs a missing entry
// stays unanswered instead of citing a wrong line.
const MAX_COMMITS = 100;
const MAX_FILES = 300;
const MAX_NAMED = 5;
const HEX = /\b[0-9a-f]{7,40}\b/gu;
const FOUND = /^[0-9a-f]{40,64} (\w+) (\d+)$/u;
const NEWLINE = 10;
const STATUS = { A: "added", M: "modified", D: "deleted", T: "changed in type" };

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

// Runs git with `input` on stdin and returns its output as bytes.
function gitBytes(repo, args, input = "") {
  try {
    return execFileSync("git", args, { cwd: repo, input, maxBuffer: 256 * 1024 * 1024 });
  } catch (error) {
    throw new Error(oneLine(error.stderr?.toString() || error.message));
  }
}

function isAncestor(repo, older, newer) {
  const { status, stderr } = spawnSync("git", ["merge-base", "--is-ancestor", older, newer], {
    cwd: repo,
    encoding: "utf8",
  });
  if (status !== 0 && status !== 1) {
    throw new Error(oneLine(stderr || `git merge-base --is-ancestor exited ${status}`));
  }
  return status === 0;
}

const ancestry = (yes) => (yes ? "is an ancestor of" : "is not an ancestor of");

// The files the review's diff changes, with renames split into a delete and
// an add, as the diff prep writes shows them.
function changedFiles(repo, base, head) {
  const fields = gitBytes(repo, ["diff", "--name-status", "--no-renames", "-z", base, head])
    .toString("utf8")
    .split("\0");
  const files = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    files.push({ status: STATUS[fields[index]] ?? fields[index], path: fields[index + 1] });
  }
  // ASSUMPTION: a path holding a newline cannot be asked of cat-file, so it is
  // left out; Git allows such paths, but no repository this pack reviews has one.
  return files.filter(({ path }) => !path.includes("\n"));
}

// The byte and line count of each `<commit>:<path>`, or null where that path
// is not a file at that commit. One cat-file reads them all.
function blobStats(repo, specs) {
  if (specs.length === 0) {
    return [];
  }
  const out = gitBytes(repo, ["cat-file", "--batch"], specs.map((spec) => `${spec}\n`).join(""));
  let offset = 0;
  return specs.map(() => {
    const end = out.indexOf(NEWLINE, offset);
    const found = FOUND.exec(out.subarray(offset, end).toString("utf8"));
    offset = end + 1;
    if (!found) {
      return null;
    }
    const bytes = Number(found[2]);
    const content = out.subarray(offset, offset + bytes);
    offset += bytes + 1;
    return found[1] === "blob" ? { bytes, lines: content.filter((byte) => byte === NEWLINE).length } : null;
  });
}

// The commits the PBI and its sub-issues name, as hex abbreviations that
// resolve to a commit in the checkout, in the order they first appear.
function namedCommits(repo, texts) {
  const tokens = [...new Set(texts.join("\n").match(HEX) ?? [])];
  if (tokens.length === 0) {
    return [];
  }
  const input = tokens.map((token) => `${token}^{commit}\n`).join("");
  const rows = gitBytes(repo, ["cat-file", "--batch-check"], input).toString("utf8").split("\n");
  const seen = new Set();
  return tokens.flatMap((token, index) => {
    const found = FOUND.exec(rows[index] ?? "");
    const sha = found?.[1] === "commit" ? rows[index].split(" ")[0] : null;
    if (sha === null || seen.has(sha)) {
      return [];
    }
    seen.add(sha);
    return [{ token, sha }];
  });
}

function leftOut(count, what) {
  return count > 0 ? [`${plural(count, what)} more are not listed here`] : [];
}

// One line per fact. Every line names what it is about, so a line read alone,
// as an investigator cites it, still says the whole fact.
export function gitFacts({ repo, base, baseRef, head, texts }) {
  const tip = git(repo, ["rev-parse", `origin/${baseRef}^{commit}`]);
  const commits = git(repo, ["log", "--reverse", "--format=%H %s", `${base}..${head}`]).split("\n").filter(Boolean);
  const files = changedFiles(repo, base, head);
  const kept = files.slice(0, MAX_FILES);
  const named = namedCommits(repo, texts).slice(0, MAX_NAMED);
  const points = [
    { label: "the merge base", sha: base },
    { label: "head", sha: head },
    ...named.map(({ token, sha }) => ({ label: `PBI commit ${token}`, sha })),
  ];
  const stats = blobStats(
    repo,
    points.flatMap(({ sha }) => kept.map(({ path }) => `${sha}:${path}`)),
  );
  const sizes = points.flatMap(({ label, sha }, point) =>
    kept.map(({ path }, file) => {
      const stat = stats[point * kept.length + file];
      const what = stat ? `is ${plural(stat.bytes, "byte")} and ${plural(stat.lines, "line")}` : "is not a file";
      return `at ${label} (${sha.slice(0, 12)}), ${path} ${what}`;
    }),
  );
  return [
    "Git facts for this review, written by review prep. Each line states one fact.",
    "A line count counts newline characters, as wc -l does.",
    `head is ${head}`,
    `the merge base is ${base}; the review's diff runs from it to head`,
    `origin/${baseRef} is ${tip}`,
    `origin/${baseRef} ${ancestry(isAncestor(repo, tip, head))} head`,
    `${plural(commits.length, "commit")} from the merge base to head`,
    ...commits.slice(0, MAX_COMMITS).map((line) => `commit ${line}`),
    ...leftOut(commits.length - MAX_COMMITS, "commit"),
    ...kept.map(({ status, path }) => `${path} is ${status} by this pull request`),
    ...leftOut(files.length - MAX_FILES, "changed file"),
    ...named.flatMap(({ token, sha }) => [
      `PBI commit ${token} is ${sha}`,
      `PBI commit ${token} ${ancestry(isAncestor(repo, sha, head))} head`,
      `PBI commit ${token} ${ancestry(isAncestor(repo, sha, base))} the merge base`,
    ]),
    ...sizes,
  ];
}

// The titles and bodies of the PBI and its sub-issues, as prep saved them,
// which is where a PBI names the commits its evidence was measured at.
export function issueTexts(dir) {
  const pbi = readJson(at(dir, "pbi.json"));
  const pages = readJson(at(dir, "sub-issues.json"));
  return [pbi, ...pages.flat()].flatMap(({ title, body }) => [title ?? "", body ?? ""]);
}

// Writes the facts and returns where they are and their hash, for brief.json.
export function writeGitFacts({ dir, ...facts }) {
  const path = at(dir, "git-facts.txt");
  const text = `${gitFacts(facts).join("\n")}\n`;
  writeFileSync(path, text);
  return { path, sha256: sha256(text) };
}

// The flags that say what an answer may cite: the checkout under review and,
// when prep wrote Git facts, that file. A review directory from before the
// facts file has none, and resumes with the checkout alone.
export function citeFlags(dir) {
  const { root, gitFacts: facts } = readJson(at(dir, "brief.json"));
  if (!facts) {
    return [`--root=${root}`];
  }
  if (sha256(readFileSync(facts.path)) !== facts.sha256) {
    throw new Error(`${facts.path} changed after review prep wrote it`);
  }
  return [`--root=${root}`, `--facts=${facts.path}`];
}

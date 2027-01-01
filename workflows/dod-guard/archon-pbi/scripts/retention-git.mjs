// Read and preserve regular-file dirties only. Ambiguous statuses fail closed.
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { digest } from "./retention-contract.mjs";

export const command = (executable, args, { cwd, encoding = "utf8" }) => execFileSync(executable, args, {
  cwd, encoding, windowsHide: true, timeout: 15_000, maxBuffer: 64 * 1024 * 1024,
});
export const git = (cwd, args, encoding) => command("git", args, { cwd, encoding });
export const text = (cwd, args) => git(cwd, args).trim();
const inside = (parent, child) => {
  const rel = relative(parent, child);
  return Boolean(rel) && !rel.startsWith("..") && !isAbsolute(rel);
};

function regularFile(root, name) {
  const path = resolve(root, name);
  if (!inside(root, path) || realpathSync(path) !== path || !lstatSync(path).isFile()) {
    throw new Error("dirty path is not a regular file inside the owned checkout");
  }
  return path;
}

function fileOf(root, field) {
  if (!/^(?:[ MA]{2}|\?\?) /u.test(field)) throw new Error("unsupported dirty status; retain nothing automatically");
  const name = field.slice(3);
  const path = regularFile(root, name);
  const size = lstatSync(path).size;
  if (size > 64 * 1024 * 1024) throw new Error("dirty file exceeds retention limit");
  return { path: name, status: field.slice(0, 2), size, sha256: digest(readFileSync(path)) };
}

export function readDirty(root) {
  const fields = git(root, ["status", "--porcelain=v1", "-z", "-uall"]).split("\0").filter(Boolean);
  if (fields.length > 500) throw new Error("too many dirty paths for bounded retention");
  const files = fields.map((field) => fileOf(root, field));
  if (files.reduce((sum, file) => sum + file.size, 0) > 256 * 1024 * 1024) {
    throw new Error("dirty data exceeds retention limit");
  }
  const diff = git(root, ["diff", "--binary", "--no-ext-diff", "--no-textconv"], "buffer");
  const staged = git(root, ["diff", "--cached", "--binary", "--no-ext-diff", "--no-textconv"], "buffer");
  return { files, diffSha: digest(diff), stagedSha: digest(staged) };
}

export function retainedName(issue, owner, head) {
  return `retained/${issue}-canceled-${owner.slice(0, 8)}-${head.slice(0, 12)}`;
}

export function branchExists(root, name) {
  return text(root, ["for-each-ref", "--format=%(refname)", `refs/heads/${name}`]) === `refs/heads/${name}`;
}

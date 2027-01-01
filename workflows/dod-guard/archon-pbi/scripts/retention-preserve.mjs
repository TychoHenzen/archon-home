// A local preservation copy precedes any branch switch. No dirty material is pushed.
import { copyFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { digest } from "./retention-contract.mjs";
import { git } from "./retention-git.mjs";

const inside = (parent, child) => {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

function copyFile(path, dest, file) {
  const target = resolve(dest, "working-files", file.path);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(resolve(path, file.path), target);
  if (digest(readFileSync(target)) !== file.sha256) throw new Error("retention copy differs from preview");
}

function saveDiff(path, dest, { name, args, expected }) {
  const bytes = git(path, args, "buffer");
  if (digest(bytes) !== expected) throw new Error("retention diff differs from preview");
  writeFileSync(resolve(dest, name), bytes, { flag: "wx" });
}

export function preserve(root, dest, preview) {
  const { checkout } = preview.plan;
  const absolute = resolve(dest);
  const parentIsReal = realpathSync(dirname(absolute)) === dirname(absolute);
  if (!parentIsReal || inside(root, absolute) || inside(checkout.path, absolute)) {
    throw new Error("evidence directory must be outside both checkouts in an existing non-symlink parent");
  }
  mkdirSync(absolute);
  for (const file of checkout.files) copyFile(checkout.path, absolute, file);
  saveDiff(checkout.path, absolute, {
    name: "unstaged.diff", args: ["diff", "--binary", "--no-ext-diff", "--no-textconv"], expected: checkout.diffSha,
  });
  saveDiff(checkout.path, absolute, {
    name: "staged.diff", args: ["diff", "--cached", "--binary", "--no-ext-diff", "--no-textconv"],
    expected: checkout.stagedSha,
  });
  writeFileSync(resolve(absolute, "before.json"), `${JSON.stringify(preview, null, 2)}\n`, { flag: "wx" });
  return absolute;
}

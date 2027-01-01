import { LATE } from "./cleanup-worktree.mjs";

export const emptyReport = () => ({
  cleaned: [],
  deinitialized: [],
  kept: [],
  skipped: [],
  unchecked: [],
  orphans: [],
  failed: [],
});

export const branches = (entries) => new Set(entries.map((entry) => entry.branch));

export const answered = (answer, pass) =>
  pass.unchecked.map((entry) => ({ ...entry, git: answer(entry.error) }));

export function withoutRerun(first, { deinitialized, kept, failed }, answer) {
  const { cleaned, skipped, orphans } = first;
  return { cleaned, deinitialized, kept, skipped, unchecked: answered(answer, first), orphans, failed };
}

export function finish({ first, last }, { deinitialized, kept, failed }, answer) {
  const settled = new Set([...branches(kept), ...branches(failed)]);
  const emptied = branches(deinitialized);
  const unsettled = (entries) => entries.filter((entry) => !settled.has(entry.branch));
  const refused = unsettled(last.refused);
  const late = refused.filter((entry) => !emptied.has(entry.branch)).map(({ branch }) => ({ branch, reason: LATE }));
  const stillFailed = unsettled(last.failed).map(({ branch, error }) => ({ branch, error }));
  const again = refused
    .filter((entry) => emptied.has(entry.branch))
    .map(({ branch }) => ({ branch, error: "git still refused it after its submodules were emptied" }));
  failed.push(...stillFailed, ...again);
  const cleaned = [...new Set([...first.cleaned, ...(last === first ? [] : last.cleaned)])];
  const skipped = [...last.skipped, ...late];
  return { cleaned, deinitialized, kept, skipped, unchecked: answered(answer, last), orphans: last.orphans, failed };
}

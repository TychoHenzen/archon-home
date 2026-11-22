# dod-guard workflows for Archon

This folder is an Archon workflow pack (`archon-plugin.json`). It holds only the
workflows. dod-guard is a separate repository, and these workflows read its
skills, agent instructions, standards and scripts from its checkout at
`C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard`. Command prompts name
that path directly, and scripts get it from `archon-shared/scripts/dod-guard.mjs`.
If dod-guard moves, change both.

The workflows run whatever branch that checkout has out. Keep it on `master`.

Each workflow is the Archon form of the dod-guard skill of the same name. The
skill stays the one source of the method. Archon supplies fresh read-only
sessions, scripts that check their output, multi-select forms for a
maintainer's choices, and draft pull requests. Every workflow's YAML
description says when to use it and how to answer its form.

Run the script tests from this folder:

```bash
node --test archon-*/scripts/*.test.mjs
```

## goal-sdlc

Works through the repository's linked GitHub Project queue, one parent PBI at a
time, until nothing eligible remains:

```bash
archon workflow run goal-sdlc --branch goal-sdlc/run
```

Each iteration re-reads GitHub. `closure.mjs` closes what was delivered,
`select-next.mjs` picks the root, and the one owner whose condition the root
meets runs as a fresh session: refine-backlog-item, next-ticket,
submit-draft-pr, review-pr, fix-pr-review, complete-pr, conflict triage, or a
required-check repair. An In Progress root is first read by an assessment
session that names its owner from the handoff, the pull request and its review.

next-ticket runs in three parts. A start session creates the branch and checks
readiness. Each step plan then runs in its own session on the model-routing
ladder: cheap tasks climb small, small, medium, medium, large, and standard
tasks climb medium, medium, large. A finish session verifies, records evidence
and pushes. The workflow commits each task's `File:` paths itself, and an
attempt that touched any other path fails and climbs the ladder. review-pr runs
its planner, investigators, verifier, four lens judges and merge pass as
separate sessions, with the scan, batching and posting done by its script.

Nothing pauses for a person. A root that cannot advance, repeats a stage, or
exhausts a task's ladder is parked on its issue with `park.mjs`, and the queue
moves on. A stage that stops with uncommitted work has it kept as a pushed
commit on the issue's own branch first. The final report lists the queue
state, the holds and every step the run took.

Left out of the skill on purpose: peer-session checks, agent retirement,
plugin reload between stages, and the friction log. Archon's run log and fresh
sessions cover the first three, and the report replaces the fourth.

Every loop body is its own workflow, because the Archon editor shows a loop or
include node only as read-only YAML. Each loop holds a single include, and the
workflow it names opens in the editor as a full graph:

| Workflow | One run of it is |
| --- | --- |
| `goal-sdlc` | preflight, the loop over roots, the report |
| `goal-sdlc-root` | one root: queue, owner routing, every owner's stages, settle |
| `goal-sdlc-task` | one next-ticket task on its ladder's tier |
| `goal-sdlc-review-verify` | one investigate-and-verify round of review-pr |
| `goal-sdlc-review-batch` | one investigator batch |
| `goal-sdlc-review-judge` | one round of the four lens judges |
| `goal-sdlc-review-merge` | one merge-and-build round |

Only `goal-sdlc` is meant to be run. Archon allows at most three levels of
include, which is why review-pr's own steps sit in `goal-sdlc-root` rather
than in a block of their own. A block's commands live in its own `commands/`
folder, because Archon resolves a command from the folder of the workflow that
uses it, and a folder may hold only one workflow file.

The fixtures in `archon-goal-sdlc/fixtures/` dry-run the empty-queue,
next-ticket and review-pr paths through every block:

```bash
archon workflow test goal-sdlc
```

## blind-rewrite

```bash
archon workflow run blind-rewrite --branch rewrite/<slug> --input target=<repo-relative path>
```

A session writes the behavior contract while it can still see the original.
The target is then deleted, and a fresh session with no shell writes the
replacement. While a writer runs, the original is in neither the run's checkout
nor its artifacts folder. Other copies remain on the machine, and the writer is
told not to open them, but nothing enforces that. The checks must pass on the
original before anything is deleted. It ends with a draft pull request
(`--input open_pr=false` stops at the commit). A code target needs tests around
it.

## Cleanup and migration

These four change the repository and end with a draft pull request
(`--input open_pr=false` stops at the commits):

```bash
archon workflow run doc-reconcile --branch docs/reconcile
archon workflow run clean-house --branch chore/clean-house
archon workflow run codex-migrate --branch chore/codex-migrate
archon workflow run skill-debug --branch fix/skill-debug-<name> --input skill=<name>
```

- doc-reconcile judges each candidate pair of documentation claims in a fresh
  session and edits only where `git log -L` dates the two sides decisively.
- clean-house surveys duplicate and obsolete implementations read-only, offers
  each Strong or Fair pair on a form, and deletes only what the maintainer
  picks, in one revertible commit.
- codex-migrate proposes slices, runs each picked slice in its own session,
  and commits a slice only when its verification passes.
- skill-debug scores a skill's recent runs from the session transcripts and
  turns each finding the maintainer accepts into one verified edit.

After every session that edits, a script compares what it changed with the
plan or the approval, and an edit outside them is undone.

## skill-migrate

```bash
archon workflow run skill-migrate --branch migrate/<name> --input target=<repo-relative path>
```

Blind-rewrites one skill, agent definition, CLAUDE.md, memory file or instinct
file for newer models. A maintainer picks the scaffolding to cut on a form. The
writer never sees the target, and a script rejects writer input that repeats
the original's wording. The target is restored byte for byte. Nothing is
committed, and the draft and its report stay in the run's artifacts.

## wiring-audit and usability-review

```bash
archon workflow run wiring-audit --branch audit/<name> --input request="<the feature and its goal>"
archon workflow run usability-review --branch review/<name> --input request="<the feature and its user>"
```

Both are read-only and take `--input issue=<number>` to read the PBI. A session
writes structured findings, and a script checks every citation against the
checkout. The report is the run's output.

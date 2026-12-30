# dod-guard workflows for Archon

This folder is an Archon workflow pack (`archon-plugin.json`). It holds only the
workflows. dod-guard is a separate repository, and these workflows read its
skills, agent instructions, standards and scripts from a copy of it.

The pbi queues (refine, build, merge, discovery, follow-up and upkeep) read a copy that
only they update. Each run's preflight first runs
`archon-shared/scripts/dod-guard-copy.mjs pin`, which fetches dod-guard's
master from GitHub into the clone at `~/.archon/dod-guard/clone`,
fast-forwards it, and pins the run to an export of that commit under
`~/.archon/dod-guard/commits/`. Every script of the run reads that export
through `archon-shared/scripts/dod-guard.mjs`, and every session through the
`dod_guard` input its brief names, until the run ends. So a dod-guard fix
reaches the next run once it merges, with no manual pull, and a run that is
already going keeps what it started with. An export that no run has started
on for two weeks is removed. The `pbi-ask` and `pbi-queue-alert` runs a queue
starts pin themselves the same way, in every node that loads dod-guard, and a
question that waited longer than its export was kept takes master as it is
when the answer comes.

When the internet is down, a scheduled run waits instead of failing. Its first
node tries again every 30 to 90 seconds, for up to 12 hours, and goes on once
GitHub answers (`archon-shared/scripts/network.mjs`). The waiting run holds its
queue, so later fires skip. A connection lost during a pick ends that tick busy,
and the next tick waits. A worker's route waits too, and its AI nodes retry for
about half an hour. If a worker still fails for its connection, its issue is not
held and loses no retry, and the next tick carries it on. The same holds when
the model provider's own process dies in the middle of a step, as Codex did on
2026-12-28 when Windows ran out of virtual memory. An answer you gave in
Archon waits until it can be posted on the issue. On 2026-12-15 an outage had
failed some 60 runs, each with a card that asked for nothing you could do.

The pin stops the run before any session when GitHub refuses the read, or when
the clone holds work that a fast-forward would lose: a commit that GitHub's
master lacks, another branch, or uncommitted changes. The message names the
clone, how many commits it is behind, and the one command that updates it,
`git -C "<clone>" checkout -f -B master origin/master`, which discards that
work. The queues never read or move your own checkout at
`C:/Users/siriu/mcp-servers/dod-guard`. They used to read it, and on
2026-12-06 CardCleaner issue 549 was parked on a review-script bug that
dod-guard had fixed four hours earlier, because nothing had pulled the
checkout.

A queue's `report` node runs even when the pin failed, so the run still says
why it stopped, and its script loads no dod-guard at all: `pbi-report.mjs` for
the build, refine and merge queues and their worker runs,
`discovery-report.mjs` for the discovery queue and its worker run,
`check-report.mjs` for the follow-up queue and its worker run, and
`upkeep-report.mjs` for the upkeep queue. A run with no pin file would read
your checkout, which a report that loaded dod-guard would crash on whenever
that checkout is on a branch where its modules fail to load. Each report has a
test that runs its node with no pin file and fails when the node loads any
module from `C:/Users/siriu/mcp-servers/dod-guard`
(`archon-shared/scripts/testing/watch-loads.mjs`), so an import added to a
report script that pulls dod-guard in fails the check on the pull request.

Everything else still reads your checkout at
`C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard`: the workflows you
start by hand and the script tests. Their command prompts name that path directly, and
`dod-guard.mjs` falls back to it for a run with no pin, so if dod-guard moves,
change both. Those runs use whatever branch the checkout has out, so keep it
on `master`.

This pack is kept current too. Every queue run loads its workflows from
`~/.archon`, which is a checkout of archon-home, and nothing used to update
that checkout, so on 2026-12-14 it was 44 commits behind and none of the
fixes the archon-home merge queue had merged were running. Now each pbi
queue's preflight runs `archon-pbi/scripts/pack-sync.mjs sync` right after it
pins dod-guard. The script fetches archon-home's main and fast-forwards
`~/.archon` to it. A run syncs at most once every ten minutes and never while
another run is syncing, so a merged change goes live within a tick or two. The run that updates the
pack still runs on the copy Archon froze when it started, and later runs get
the new one.

Archon freezes a run's copy of the pack without taking any lock, so a run
that starts during a fast-forward could freeze some old files and some new
ones. Each fast-forward records in `~/.archon/pack-sync/windows.jsonl` when
it wrote files, with a fingerprint of the pack's files just before and just
after. When Archon captured a run's copy within a minute of such a write, the
run fingerprints its own copy, and if the copy matches neither side it stops
in its preflight before it reads anything else. The next tick captures the
pack again. The check compares contents rather than times because Archon
shares one copy among every run whose pack is the same, so a clean copy
captured just after a write must pass. That stop is the only way pack-sync
fails a run.

pack-sync leaves `~/.archon` alone when a fast-forward could lose work in it:
uncommitted changes to tracked files, another branch, or commits GitHub's
main lacks. The queues go on running on the pack as it is. Once the pack has
been stuck for two hours, a `pbi-queue-alert` run tells you why, and it comes
back every eight hours while the pack stays stuck. So edit the pack in a
worktree, never in `~/.archon` itself.

Each workflow is the Archon form of the dod-guard skill of the same name. The
skill stays the one source of the method. Archon supplies fresh read-only
sessions, scripts that check their output, multi-select forms for a
maintainer's choices, and draft pull requests. Every workflow's YAML
description says when to use it and how to answer its form.

Run the script tests from this folder:

```bash
node --test "archon-*/scripts/*.test.mjs" "archon-shared/codex/*.test.mjs" "archon-shared/mcp/*.test.mjs"
```

## Checking a branch

Archon reads a workflow's dry-run fixtures (`fixtures/*.stubs.yaml`) from the
pack installed under `~/.archon/workflows/dod-guard`, not from this
repository's `workflows/` folder, and `archon workflow test` takes no
`--workflow-source`. So in a
branch worktree `archon workflow test pbi-build-queue` runs the installed
pack's fixtures: a new fixture file on the branch is never run, and a stage
that sees those pass believes its own pass. `archon workflow test
./archon-pbi-build-queue` only prints "No fixtures found". Every
`archon workflow test <name>` below checks the installed pack, which is right
after an install and wrong on a branch.

To run a branch's own fixtures and validator, run this from this folder:

```bash
node archon-shared/scripts/pack-check.mjs fixtures
node archon-shared/scripts/pack-check.mjs fixtures --only=pbi-build-queue
node archon-shared/scripts/pack-check.mjs validate
node archon-shared/scripts/pack-check.mjs all
```

`fixtures` runs every fixture of this folder, or the ones of the workflow
`--only` names. `validate` runs `archon validate workflows` on that home's
copy of this folder, which checks each workflow, its includes' inputs, its
node references and its `mcp:` config files, and reports on this pack's
workflows only. It checks the home's copy because every `mcp:` path here is
relative to its own workflow file (`../archon-shared/mcp/edit-codex.json`),
which Archon resolves for a workflow of the home and not for a folder given
as `--workflow-source`. `all` runs both and reports both. Each command exits 1
when its check fails.

The script copies this folder, uncommitted files included, into a temporary
Archon home as that home's only pack, adds the claude provider there with
`archon provider add claude` (Archon loads no workflow without it, and the add
downloads it from github.com/coleam00/Archon, so it needs the network), and
runs Archon with `ARCHON_HOME` set to that home. Your own `~/.archon` is not
read or written, and no fixture exists only in the installed pack, so the
result is the branch's alone. The home is deleted afterwards. `--home=<dir>`
uses a folder of your choosing and keeps it, which saves the download on the
next run. Every run empties `<dir>/workflows`, so the script marks a home it
made (a `.pack-check-home` file) and refuses a `<dir>` whose `workflows` folder
holds files and has no mark, with nothing deleted. Give `--home` a new or empty
folder, never your own `~/.archon`.

The validator needs bun on PATH, because Archon warns about each script node
that runs on bun when it is missing, and the check fails on those warnings. The
validator fails on any error and on any warning that no issue owns. A
warning an open issue owns is listed in
`archon-shared/scripts/validator-owned.json` and does not fail the check: today
the list is empty. Delete an entry when
its issue clears the warning, which the check tells you when it happens. Do not
add an entry for a new warning: assign the output to a variable and quote the
variable (`var=$node.output.field`, then `"$var"`), as the validator's hint
says.

CI runs `fixtures` and `validate` in the `test` job after the script tests, on
Archon 0.18.0, the release the owner runs, downloaded from the public releases
of coleam00/Archon and checked against its SHA-256, with bun set up by
`oven-sh/setup-bun`. No check waits on a machine
only the owner has. A pull request that breaks a fixture, an include's inputs
or a node reference, or adds a warning no issue owns, fails the required check.

Archon Home build stages whose acceptance asks for the controlled branch
probe run it from their own checkout and retain `branch-probe/evidence.json`
in their run artifacts. For a build worker already set up on a committed
Archon Home checkout, start `pbi-build-queue` with `--input branch_probe=true`
to have its worker run this check after its
build steps, before releasing the slot. Workers do not run it by default.

To reproduce the probe separately, first commit the branch pack and create
the scratch directory, then run this from the repository root:

```bash
node workflows/dod-guard/archon-pbi-build-work/scripts/live-probe.mjs run --pack=workflows/dod-guard --scratch="$scratch"
```

The command starts two real Archon runs in a separate temporary home: one
returns `branch probe passed`, and one fails with `probe input rejected`.
Its output includes both run IDs and the committed branch revision. The
command requires a clean checkout so the revision identifies the exact pack
that ran. It removes its temporary home when both results are collected.

## The pbi queues

Three workflows deliver the PBIs on the repository's linked GitHub Project
unattended. Each run of a queue works on one root issue and ends, and the
trigger's next fire takes the next one:

```bash
archon workflow run pbi-refine-queue
archon workflow run pbi-build-queue
archon workflow run pbi-merge-queue
```

### A tick and its worker

Most fires of a queue find nothing to do: on 2026-12-11, 75 to 87 percent of
the refine, build and merge queues' runs did. Archon builds a worktree for a
run before its first node, and in a project with submodules that means a
checkout of the Assets submodule, so an idle fire used to pay for a worktree
it never used, and when that build timed out ("Timed out creating workspace")
or its submodule checkout failed ("Submodule initialization failed") the run
failed with nothing done and left a locked, half-built worktree behind
(archon-home #132). So a queue's run is two runs:

- The **tick** is the run the binding starts, under the queue's own name
  (`pbi-build-queue`). It sets `worktree: enabled: false` and
  `mutates_checkout: false`, so Archon builds no worktree for it when its
  binding asks isolation `default`, and it runs in the repository's own
  checkout, which it only reads. It pins dod-guard, checks the repository and
  runs `pick`. A tick that picks nothing (idle, busy, or short of API budget
  or memory) ends there, and costs no worktree.
- The **worker** (`pbi-refine-work`, `pbi-build-work`, `pbi-merge-work`;
  `pbi-discovery-work` for the discovery queue, `pbi-follow-up-work` for the
  follow-up queue) is the run the tick starts,
  detached, once its pick or collect has found work. Archon builds its
  worktree, with the submodules, as for any run, so the work still happens in
  a worktree of its own, isolated from the other queues'. Its first node copies
  what the tick left (the pick, the Project snapshots, the plugin list and the
  dod-guard pin), and from there it is the queue run described below: its
  `preflight` checks the worktree and a clean checkout, then `steps`,
  `close` and `report`. The worker's branch is named after its tick
  (`archon/task-<worker>-<first 8 characters of the tick id>`), and the
  tick's `close` and `report` name the worker run, so one root's story is two
  runs linked by the id.

The tick waits up to 15 minutes for the worker to build its worktree, which is
the point where Archon sets the run's working path. If the build timed out, or
its submodule checkout failed, the tick removes what the failed build left (a
worktree of the worker's branch, locked, and the branch, unless the branch
holds a commit that is on no remote), takes no root, and ends **completed**.
Its report is busy, and says "This tick's worktree could not be built", names
Archon's error, and says the root it chose stays as it was, so the next tick
chooses again. Any other failure of the worker's launch fails the tick's
`work` node, and the report then says the root was chosen but its worker run
did not start. `pick` counts a live worker as its queue at work, so no second
tick picks beside a worker that is still going.

`daily-review` counts such a tick as completed and as a setup skip
(`setupSkips`), not as failed. The worker run Archon failed while it built
its worktree, with no node started, is also kept out of the failed runs and
counted as a setup skip on its own row. A busy day's failed runs list only
the runs that really failed.

The PBIs are the GitHub issues themselves. No queue keeps a state store:
every step that acts re-reads the Project with dod-guard's `closure.mjs` and
queue classifier, and a run's only memory is its own step history. The one
copy is the last Project snapshot of each repository, which a pick that
finds nothing to do reads instead of GitHub while GitHub shows no change
(see "What a fire reads from GitHub" below). The
root's GitHub state alone decides which queue holds it, so no two queues ever
take the same root:

| Queue | Holds a root that is | Owners it runs |
| --- | --- | --- |
| `pbi-refine-queue` | in Backlog, or in Todo with a body that fails refinement or a reply from the owner that no refinement has read | refine-backlog-item, or refine-spec on the spec flow |
| `pbi-build-queue` | in Todo, or In Progress with no open pull request | next-ticket, submit-draft-pr, and refine-backlog-item once for a missing step plan; on the spec flow, the plain or test-first build and its submit |
| `pbi-merge-queue` | In Progress with an open pull request from its own branch | review-pr once, fix-pr-review, a required-check repair, after a conflict triage and submit-draft-pr, and complete-pr |

The build queue stops at the draft pull request. Once a root has one open
pull request from its own `codex/<n>-` branch, draft or not, the merge queue
holds it: one review-pr review, one fix-pr-review pass on its threads, and
then the merge. complete-pr refuses to merge while any thread is open, so
every one counts, whoever wrote it and whatever its severity: a person's
remark, a CodeQL alert or a MINOR finding goes to fix-pr-review, which fixes
or answers it and resolves the thread. A pull request gets one review, and
a head that moved after it (a fix, a check repair, a merge of the base
branch) gets fresh checks, never a second review.

An ordinary ticket merges with no session: `complete.mjs` runs complete-pr's
ordinary proof and its guarded merge helper directly, and syncs a branch that
fell behind its base once. When the proof classifies a ticket as structured,
or refuses it, the ticket still goes to a complete-pr session. So does a
ticket with a direction waiting on its issue (the owner's answer, the
resolver's follow-up or a retry note), since only a session reads one.

Dependabot's pull requests link no issue, so no root stands for them and
`pick` never takes one. When a merge queue run's `pick` finds no root, its
`dependabot` node (`dependabot.mjs`) merges one of them instead: the oldest
whose checks have all passed, through complete-pr's helper with
`--no-linked-issue`, which syncs a branch behind its base, waits for the
required checks and merges at the verified head. It runs no review-pr,
because a version bump has no PBI to review against, so the required checks
are its whole gate. A dependabot pull request with a failed check stays open
for the owner, and one that conflicts with its base waits for dependabot to
rebase it. When complete-pr stops on one, the node leaves a comment on it
that says why and names the head it stopped at, and later runs pass over it
until that head changes, so one stuck bump never holds the newer ones back.
Issue work keeps priority, so a repository with roots waiting
merges no dependabot pull request until they clear.

A run starts with `preflight`, then runs `pick`, the `steps` loop and
`close` once for each root it takes, and ends with `report`. `preflight`
pins the run to dod-guard's master (see the top of this file), then checks the
repository. The worker's own `preflight` checks its worktree and a clean
checkout, which the tick, in the repository's own checkout, never needs. `pick`
takes one root, or says why it takes none. Once the build or merge queue has picked a root, `pick` also checks
push access and quality-guard, and fails the run when either is missing. A
run that picks nothing skips both checks: the push-access check is a network
call, and the quality-guard check starts the Claude CLI. `pick` takes no
root when another run of the same queue is live, when nothing is
waiting, or when enough work already waits for the next queue. It also
takes none, and ends the tick busy, when it has not finished reading the
Project within 8 minutes of its start: its reason gives the time in UTC,
and the next tick picks again. Archon would otherwise stop the pick at 10
minutes and fail the run, as it failed five runs on the busy evening of
2026-12-09 (`archon-pbi/scripts/deadline.mjs`). The refine
queue takes no root while enough refined roots wait for the build queue, and
the build queue starts no Todo root while enough pull requests wait for the
merge queue (see "How much work waits" below). The build queue resumes In
Progress work first, putting the root that is furthest along at the front,
and it starts no Todo root while another root is in flight. A root is in
flight when its own `codex/<n>-` branch is pushed with no pull request and
the root is waiting, because it is held, was sent back to refinement, or is
parked on a question to the owner. When the build queue holds its Todo roots
back for that reason, the pick reason names the root in flight, its branch
and why that root waits. The queue still starts a Todo root that the root in
flight waits on, either as an open blocker or as the issue its parked
question waits for, because holding that Todo root back too would leave both
roots waiting forever. A root in flight that waits for the owner's answer to
a question holds no Todo root back, because only the owner can end that
wait. On 2026-12-09 and 2026-12-10 the write-off build queue stood idle for
five and six hours behind one such question. Since then, the queue starts
one Todo root beside a root that waits for an answer. A root that the
workflow stopped trying after two stops also holds no Todo root back, and the
queue starts one Todo root beside it, because the workflow's hold comment on
that root stays until someone deletes it. An explicit wait on another
repository also lets one independent Todo root start if the queue has no
in-repository blocker to advance. On 2026-12-30 archon-home #294 waited on
an upstream runtime fix and kept four unrelated ready roots idle. That
external wait stays parked until its dependency closes. On 2026-12-12 write-off issue #142
stopped twice on timeouts, and eight ready Todo roots waited behind it
overnight. If the Todo root the queue started beside a waiting root also
comes to wait, two roots are in flight and no third starts, so at most two
branches are ever half built. Before 2026-12-04 a parked root did not count
as in flight, because dod-guard's classifier checked whether a root was
parked before it checked for a pushed branch. As a result, issues #64, #66, #67 and #68 in the write-off repository
were each left half built while the queue started the next Todo root.

A closed root is never in flight, whatever branches it left behind, because
no queue takes a closed issue and so nothing would end its hold. On
2026-12-06 dod-guard issues #1317 and #1318 were closed by hand after
another issue's pull request delivered them. Their own branches stayed
pushed, and the build queue started none of nine ready Todo roots for 15
hours.

The in-flight rule does not guarantee that a hold ever ends, so the build
queue's `pick` also watches for one that does not
(`archon-pbi/scripts/idle.mjs`). When every build tick over the last two
hours has held back ready Todo roots because a root is in flight, `pick`
starts a `pbi-queue-alert` run. That run shows in Archon's attention queue
how long the queue has been held, how many Todo roots wait, and the pick
reason. The alert releases nothing, because only you can tell a wedged queue
from half-built work that should finish first. Mark it as seen once you have
looked. One alert is open per repository at a time, and while the queue
stays held it comes back after about eight hours. The build queue also holds
its Todo roots back while enough pull requests wait for the merge queue, and
that hold raises no alert, because it ends as soon as the merge queue merges
a root, and the Pipeline page reports a merge queue that cannot run.

Of the Todo roots it can start, the build queue takes the owner's before the
ones pbi-discovery-queue filed, whatever their Project order. It knows a
filed discovery by the `<!-- pbi-discovery <ref> -->` lines in its body,
which refine and refine-spec keep. Refinement can leave a Todo root with work
already on its own branch, when it corrects a plan or rewrites a spec whose
build stopped. The build queue resumes that root like In Progress work, but
only when the branch is the sole reason the root cannot start as an ordinary
Todo root. To check this, the queue classifies the root again as if the
branch did not exist, with the same spec rules it applies to every other
root. The refine queue first fixes any Todo root whose body fails refinement,
and only then refines new Backlog roots. Each pass of the `steps` loop runs
one `pbi-step`, which routes the root again and runs the stage that owns it
next. The loop stops once the root has moved to another queue, is held, or
is complete. `close` reports the root and posts the discoveries its stages
recorded.

A refined issue tells the owner that a plain reply overrules one of its
decisions. The queues act on such a reply before the build starts
(`archon-pbi/scripts/reply.mjs`, issue #86). Every comment the workflow posts
starts with a `## ` heading or has a `<!-- marker -->` line, because the
workflow posts with the owner's own token and cannot tell the two apart any
other way. A comment with neither, from the owner or a collaborator, is a
reply. While a Todo root has a reply that no `## Owner replies read` record
covers, the queue treats the root as needing refinement: the build queue
leaves it alone and the refine queue takes it, past its Todo limit, and its
refine stage gets the replies in the owner's own words as its direction. When
that stage advances, `settle` posts the record, naming the newest reply it was
given, so the same reply never sends the root back twice and a later one
does. A reply on an In Progress root changes nothing: the build is not
stopped, and the next refinement reads the reply. A `## Refine again` record
still sends a Todo root back with its reason as direction.

Each queue run works on one root: it picks, runs the root's steps, closes it
and ends. The trigger's next fire takes the next root, so every root starts
in a fresh run with the pack and dod-guard's code as they are at that
moment. Before issue #85 a run went on to the next root whenever the last
one left its queue, up to four roots a run for the refine and merge
queues and three for the build queue. Such runs lasted up to 32 hours on
code they had loaded at their start, so a fix merged meanwhile never reached
the roots they took later. The run's last node, `report`, is its result: the
root it took, or why it took none, and that root's issue as the list of
roots.

Archon keeps a worker run's worktree after the run ends, and git checks a
branch out in only one worktree at a time. So `close` detaches its worktree from the
root's `codex/<n>-` branch, and `pick` passes over a root whose branch another
worktree still has checked out, naming that worktree. A run that was cancelled
or crashed never reaches `close`, so its worktree keeps the branch and that
root waits. `git -C <path> switch --detach` frees the branch at once and
removes nothing, and it works in a locked worktree too. Otherwise the worktree
goes after 14 days without activity: the Archon server's own age sweep removes
it, and in a project with submodules, where git refuses that removal,
`worktree-cleanup`'s age pass does.

Every worktree also shares the same branches, so commits that a stage makes
on a root's branch and never pushes stay on that branch for every later run.
On 2026-12-10 three runs failed this way when they switched to such a
branch, and archon-home #43 and write-off #138 were parked. Now no stage's
commits stay only on the local branch (`archon-pbi/scripts/publish.mjs`
and `branch.mjs`). After every stage, `settle` pushes them to the issue's branch, so they show
on the pull request. Before a stage that works on a pull request's branch,
the switch to that branch does the same with commits an earlier run left
there, and a local branch that is behind GitHub's copy fast-forwards. When
GitHub's copy has moved on as well, for example because GitHub merged the
base into it, only a force-push could put the local commits on the issue's
branch. They go to a new pushed branch named `kept/<issue>-<commit>`
instead, the run's log names that branch, and the stage starts from
GitHub's copy. A red test of the test-first build, which carries a `Red`
trailer, never goes to the issue's branch either, because it is pushed only
with the change that makes it pass. A stage that stops after its red commit
has that commit kept on a `kept/` branch the same way, and the next test-first
start begins from GitHub's copy. Nothing force-pushes, and old `kept/`
branches stay until someone deletes them.

A killed git process can leave an empty `index.lock` in the checkout's git
folder, which would fail every later switch. Before the switch to a pull
request's branch and before a build's start, the pack removes an empty lock
that no running git process holds, and the output names the file
(`archon-pbi/scripts/index-lock.mjs`). A lock with content stays.

The half-done edits of a stage that stopped go to a `kept/` branch too, never
onto the issue's branch (`archon-pbi/scripts/kept.mjs`). Before 2026-12-12
`settle` committed them on the issue's branch. The next run's step plan, which
is written against the last finished commit, then found its own task already
half carried out and reported a plan defect, which sent a correct plan back to
refinement or to the owner (CardCleaner #538). Now `settle` commits the edits
on a new `kept/<issue>-<commit>` branch, pushes it, reads it back from GitHub,
and only then puts the checkout back at its commit, so the edits are never
discarded and the next stage starts from a clean checkout. The issue's branch
keeps its tip, and the pull request shows only finished tasks. The stop's
report names the branch and its commit. An edit inside a submodule or a
nested repository is in no commit of the issue's repository, so it stays in
the checkout, and then `settle` fails and names it, which keeps the stop from
being reported as saved. The next run redoes the cut-off task from the start
of its step plan, and nothing continues it from the kept edits.
A stage that dies instead of stopping never reaches `settle`, so its edits are
still in the checkout when Archon resumes the run. The switch to a pull
request's branch (`branch.mjs`) records the step it begins in the run's
`pbi/open-step.json` (`open-step.mjs`), and `settle` takes that record away
once it has kept what the stage left. A resumed run's loop starts the step
over, and its switch finds the record of the step that never settled. The
paths in the checkout are that step's own then, because only a step of the run
writes in the run's worktree. They go to a pushed `kept/<issue>-<commit>`
branch as a stopped stage's do, the checkout is clean with no merge in
progress, the node's report names the branch and the commit, and the stage
starts again from GitHub's copy of the branch. write-off #149 failed at this
switch on 2026-12-17 and was held, with a conflict triage's staged merge of
about 60 files in the checkout (#206). A path that no unfinished step of the
run left, such as a run that starts in a dirty checkout, still refuses the
switch and stays where it is. The refusal is one sentence that says how many
changed files the checkout held and names the first five, because Archon shows
only the last 2,000 characters of a failed node's stderr as its error, and the
hold reads that. If GitHub cannot take the kept commit, the switch fails and
says so, with every file still in the checkout. The start of a build
(`next-ticket`) has no such switch and keeps its own stop for a dirty
checkout. A run that dies again after its last resume is abandoned
(`dead-runs.mjs`), and its edits are first kept on a pushed kept/ branch, as
a stopped stage's are (`dead-kept.mjs`).
A branch that an earlier queue run left a kept commit on, as its newest commit
or its newest few, gets one commit on top that undoes them when a build starts
(`kept-undo.mjs undo`, from the `plans` node of pbi-step and from the start
of the plain and the test-first build), after the commits went to a `kept/`
branch of their own. It is a commit on top, because nothing force-pushes an
issue's branch. A kept commit that finished work sits above is left alone.

An In Progress root first has its owner named from the handoff, the pull
request, its review, its threads and its checks. A script (`assess.mjs`)
applies `commands/assess.md`'s rules to that read. The assessment session runs
only for what the rules do not settle: the owner's pending answer, a failed
read, two branches or pull requests, a mergeability GitHub has not worked
out yet, a plan build whose issue carries no step plan, handoff or
structured record, or a reroute to a stage whose branch or pull request is
gone. An owner the queue never runs means GitHub's facts and the
assessment disagree, so the step stops, and the resolver below decides what
happens next.

Before that, a root with no open pull request has its pushed handoff checked
in code (`handoff.mjs`). A handoff can name the branch head and still fail
the post-push proof the draft-PR stage runs, for example when refinement
changed the issue after implementation wrote it. Such a root goes straight
back to implementation, which rebuilds the handoff for the same head. It
keeps each passing observation that still meets the issue and reruns the
proof of every other row. If the rebuilt handoff still fails, the root
parks.

The installed Codex profile uses Luna medium for small, Luna high for
medium and Sol high for large. Explicit model aliases and node effort
override those defaults. See archon-shared/codex/README.md for tool access.

| Tier | Sessions |
| --- | --- |
| small: carry out a written plan or a scripted procedure, or judge where a miss costs little | step-plan tasks (first rungs), finish, submit-draft-pr, the design and hygiene lens judges, the review merge pass |
| medium: plan, choose, and make first-line fixes | refinement, assessment, start, the plain build's implementation, the render gate's shots, complete-pr, fix-pr-review, conflict triage, failed-check repair, review planner, feature and reliability lens judges, discovery decisions |
| large: solve what the others could not, and decide | the resolver, the quick-pbi interview, the render gate's judge, the last rung of every ladder |

The plain build's implementation and fix-pr-review run at high effort, below
the medium tier's xhigh, because they are the two costliest sessions.

Refinement plans from reading the code and never tries a plan out: the work
is done once, by implementation, and a plan it cannot carry out comes back
as a plan defect. The finish session runs the repository's gates once at the
head it pushes, and reruns a task's own proof only where no gate covers it.

next-ticket runs in three parts. A start session creates the branch and checks
readiness. Each step plan then runs in its own session on the model-routing
ladder: cheap tasks climb small, small, medium, medium, large, and standard
tasks climb medium, medium, large. A new worktree has no `node_modules`, so
before the first task session the workflow installs an npm project's
dependencies there (`deps.mjs`: `npm ci` from the lockfile, else
`npm install --no-package-lock`). It installs again only when `node_modules`
came from another lockfile than the checkout holds (`deps-state.mjs`). It
leaves a repository with no `package.json` at its root, or with only another
package manager's lockfile, alone, and stops the run when an install fails or
leaves a path in `git status`, so no task fails on a missing package. An install
that fails with a network error runs again after 30, 60, 120 and 240 seconds.
Any other failure stops it at once. A finish
session verifies, records evidence and pushes. The workflow commits each task's
`File:` paths itself, and an attempt that touched any other path fails and
climbs the ladder. review-pr runs
its planner, four lens judges and merge pass as separate sessions, with the
scan, the checks and the posting done by its script. The skill's
investigators and verifier do not run: each lens judge answers its own
questions from the repository, cites the line that settles each one, and the
script checks every citation. In the week to 2026-12-09 the verifier rejected
at least one batch of investigator answers in 118 of its 162 passes, the
judges then settled those questions themselves, and the two steps cost more
than half of every review.

The planner returns its plan and `review.mjs save-plan` checks it before any
judge runs. A plan the check refuses goes back to a fresh planner with the
refusal and the refused plan, twice at most, so the review stops only on a
third refusal. Until 2026-12-27 the first refusal stopped it, and three Odd
Assembly roots were parked over a missing risk text, a question 12
characters too long and one scanner id left out of a list. The script also
does the bookkeeping no planner should be asked to count
(`review-scanner.mjs`): a scanner check whose ids all belong to one file is
put on that file's slot and given the rest of the file's violations with
their evidence, and the last round cuts a scanner list that is still wrong
down to what the check accepts. That can only keep a scanner finding in the
review, never drop one.

The four lens judges run at once in the review's checkout and read it only.
They do not declare `mutates_checkout: false`, because Archon's guard cannot
tell which of four parallel nodes changed the tree: on 2026-12-23 one judge
wrote `added_list.tmp` and the guard failed all four. `review.mjs judged`
does the guard's work after they finish. A changed or staged tracked path stops
the review, so no judge's edit reaches the reviewed branch. A new untracked
file is moved to `checkout-scratch` in the review folder, every judge's answers
and result are kept, and no judge runs again.

A queue run never waits for a person. When a step blocks, when the same stage
advances a root twice in a row, or when the root still waits for refinement
after its refinement pass, a resolver session (the strong model, reading only)
works out why. The resolver then does one of four things. It sends the root
back to one of the queue's stages with a written direction, which the next
step follows. It holds the root until one other open issue or pull request
closes. It moves the root to another of the owner's repositories. Or it writes
a question for the owner. When the resolver holds a root to wait for another
issue, it asks no one: the hold comment names that issue, and the build
queue's `reask` releases the root once the issue closes. When the resolver
also worked out what the root's next step must do then, such as merging main
into the branch, the workflow posts that follow-up in a comment of its own
beside the hold (`follow-up.mjs`). The first step that works on the root after
the hold comes off, by `reask` or by hand, gets it as its direction once,
after any answer from the owner (`pending.mjs`). The direction says it was
written before the awaited issue closed, and tells the step to check it
against GitHub first.
On an In Progress root a pending follow-up, like an owner's answer, sends the
choice of the next stage to the assess session, since a scripted pick could
start a review or a merge that reads no direction, and every turn of a
test-first build gets the direction. The session may still pick either, and
no direction is marked used by a step that did not read it (`directions.mjs`).
A merge with an answer, a follow-up or a retry note waiting is not the script's
merge: `complete.mjs` waits for the required checks and hands it to the merge
session, which follows the direction. A review leaves the owner's answer and
the follow-up pending, because its judges must not see an owner's conclusion
(its planner reads only the hold's reason, below), so the next step that reads
a direction, such as the one that fixes the review's findings, gets them. When the awaited issue is already closed
by the time the workflow places the hold, it holds the root quietly instead,
and the hold's reason ends with the follow-up, which the retry quotes whole.
Moving a root asks no one either. When every file the fix changes is in another repository under
the same owner (a plugin or tool the repository uses), `move.mjs` files the
issue there with a link back, notes the move on the root, and closes the root
as not planned and Done. The owner ruled on 2026-11-26 that such an issue is
always moved, so the resolver never asks whether to move one.
A stage can also ask its own question, and that question goes to the resolver
too. The resolver answers it by taking the stage's recommended choice:
whether to rerun a flaky check, which fix to make, how to correct a plan,
where a file lives. The owner is asked only for a permission, an account, a
secret, money, or an action the workflow may not take, and then the resolver
writes the question as a message to someone who has not looked at the issue
in weeks: the decision first, then what the issue is for, where the work
stands, the choices and a recommendation, with no length limit. You read it
in Archon under the issue's title and a link to the issue. Everything else
that stops a root is a quiet hold, never a question: a cause the resolver
cannot find, a third reroute in one run (the limit is two), a resolver answer
the code cannot use, a resolver session that failed, a run that ends still
holding its root, and a quick-pbi refinement that stops after its answer
round. A stopped code review is held the same way, and the workflow never
sends it back in the same run, because the owner ruled on 2026-12-06 that a
pull request gets one review pass. Each time the resolver sent a review back,
the workflow ran a second full review while the merge queue waited, and on
write-off pull request #124 that held the queue for hours. A step that
follows the resolver's direction or the owner's answer counts as a new
attempt, so it never counts as the same stage advancing the root twice in a
row. When a stage stops with uncommitted work, the workflow first commits that
work on a pushed `kept/` branch, apart from the issue's own branch, and then
pushes the commits the stage made on the issue's branch and did not push (or
puts them on a `kept/` branch, as described above, when GitHub's copy of the
branch has moved on too).

A hold comment quotes why, cut to a few hundred characters, and says no
question is asked. The reason is what the resolver said the next run should
try, so when the cut leaves part of it out, the workflow posts all of it in a
comment of its own beside the hold, and removes any such comment an earlier
hold left. The build queue's next run releases the hold once, with a "Trying
again" comment that quotes the whole reason, and then removes the comment
beside the hold, so the reason is on the issue once. The root's queue then
tries it again, and the first step that works on the root, whichever stage it
runs, gets the whole reason as its direction (`retry.mjs`), once, after any
answer from the owner. No stage command reads the issue's comments for it,
and a review step's note is that reason alone, which goes to its planner, the
session that plans the review's questions, and is what the step is recorded as
following, without the answer or the follow-up. The
direction says the reason was written when the issue was held, and tells the step to check it against GitHub first. On an In
Progress root it sends the choice of the next stage to the assess session, as
a follow-up does. The "Trying again" comment keeps its `pbi-retry` marker, which turns from
pending to used once the step is recorded, and its `pbi-hold retried` marker,
which makes the next hold a stuck one. A note from before the `pbi-retry`
marker was added, or one a person wrote, is never handed on. If it stops
again, it is held as stuck, with its whole reason
beside the hold the same way, and stays that way until someone deletes the
hold comment; the Pipeline page lists it as stuck. A stuck hold uses up the
retries that led to it: the workflow turns the `pbi-hold retried` and
`pbi-hold timed out` markers of the issue's "Trying again" comments into
`pbi-hold spent`, which no later hold counts. So a root someone releases is
tried as a root is tried the first time, with one quiet retry before it is
stuck again. Before 2026-12-28 a retry counted for the life of the issue.
Write-off issues #94 and #98 had been retried on 2026-12-25 and 2026-12-26,
were released by hand on 2026-12-28, and were left stuck again that day at
their first stop.

A stop caused by a timeout does not use up the root's one retry, because a
timeout usually says nothing about the issue. On 2026-12-12 write-off issue
#142 was left stuck after a smoke check ran past 20 minutes and a listing of
Claude's plugins then ran past its own limit, and neither stop had anything
to do with #142. The workflow now retries a root after each timeout, up to
three times. If the root times out a fourth time, the workflow holds it as
stuck, because a root that keeps timing out is probably doing so through its
own work, such as a test it added that hangs.

A real question parks the root and a separate `pbi-ask` run puts it in
Archon's attention queue (`archon workflow attention`, or the web console).
The answer is posted on the issue, the hold comes off, and the next step on
that issue follows the answer as its direction. Deleting the hold comment by
hand releases the root without an answer.

Every question waits in the repository's main checkout, so `pbi-ask`
declares `mutates_checkout: false`: Archon cancels a run that changes files
in a checkout another live run is in, and it cancelled questions that way
seconds after they started. The queue waits until the question has reached
Archon's attention queue before the hold says so; when Archon ends the run
first, the hold asks the question on the issue instead. After `pick`, every
build queue run also runs `reask` over each open held root that no live
`pbi-ask` run holds. It reads the snapshot `pick` saved, and takes one of its
own only when `pick` left none:

- A question the workflow asked is asked again, and one whose answer is
  already on the issue is released. Abandoning a question in Archon
  therefore brings it back on the next build run; delete the hold comment to
  release the root instead.
- A wait stays until the issue it names closes, and then comes off.
- A quiet hold is released once, as above; a stuck one stays.
- Any other hold, one written before the resolver existed or by hand, is
  released back to its queue with a comment that quotes it. It never
  reaches the owner as a question.

After a `pick` that ran out of time, `reask` skips the tick and reads
nothing, since a read of its own would add load to a machine that slow. It
does the same after a `pick` that skipped the tick because the machine was
low on memory (`archon-shared/scripts/memory.mjs`), whose reason starts with
"This machine is low on memory": the read of the whole Project that `reask`
would take is the one that `pick` skipped to spare the machine. The next
tick checks again and sweeps again.

A Project that changed while a queue read it ends the tick the same way
(`archon-shared/scripts/project-changed.mjs`). Refinement, discovery and merge
run in the same Project, so an item added or taken off during a read is
expected. dod-guard's closure snapshot then stops with "item list is
incomplete: read 62, Project reports 63", and no queue plans from a short or
long list (dod-guard #1067). The pick ends busy, with a reason that starts
"The Project changed while it was read", and `reask` skips the tick, so the
turn reads the Project once. The route step stops with its root still in the
queue, and the close step leaves its root unparked. The discovery and follow-up
queues' collect steps end busy. The next tick reads the Project again. A
refused read, such as a token
without the Project scope or an HTTP 403 or 404, still fails the run.

A stage the provider's usage or rate limit stops parks nothing. Archon pauses
the run, which other runs of the queue see as busy, and at the reset it
resumes the run and routes the same root again. `limit.mjs` finds the stop in
the run's own log, counting only failures since the run last started or
resumed. Its leftovers are still kept, as a commit on a `kept/` branch, so the
resumed stages start from a clean checkout, its commits are on GitHub before Archon runs it again,
and its discoveries post when the resumed run closes.

Only the merge queue applies dod-guard's closure plan, which closes delivered
issues and sets them Done, even ones merged by hand. `--input pick_only=true`
on any queue reports which root it would take, runs no step and writes nothing
on GitHub, not even the closure plan. A refine queue at its `todo_limit`
reports idle instead.

Refinement makes the one close outside that plan. When refine-backlog-item's
research shows a Backlog root is already done on the default branch, a
duplicate of another open issue, or obsolete, it closes the root as not
planned, with the evidence in a `## Closed by refinement` comment, and sets it
Done. The root is then complete, so the build queue never takes it.
refine-backlog-item never closes a root over a product judgment, or one that
has sub-issues, a pull request or a branch. quick-pbi asks the person on hand
before it closes.

On the spec flow refine-spec also reads the repository's other open issues
before it writes a spec, from the snapshot the queue just took
(`archon-pbi/scripts/others.mjs`). The queue refines the oldest issues
first, so when the owner opens a newer issue that changes direction, the
older one usually reaches refinement first, and this check is what keeps the
build queue from building the design the owner moved away from. A higher
issue number is the newer request. When a newer issue replaces the root's
design, refine-spec closes the root as not planned with `Superseded by #<n>`,
which the owner chose on 2026-12-04 over only linking the two. When the root
replaces an older issue that nothing has started on and no other issue
supersedes yet, refine-spec names it in a supersedes record under
`## Implementation notes`: dod-guard's classifier
then holds the older issue, and the closure plan closes it once the root is
delivered. An older issue that is already being built is never superseded,
and refine-spec links the root as blocked by it instead. refine-spec also
drops from the root's scope any part that another open issue already asks
for, and leaves that part to that issue. A root that needs another issue's
behavior first is linked as blocked by that issue.

refine-spec splits a composite issue, one that asks for two or more things
that could each be delivered alone, into two to five issues that each deliver
one of them. The owner asked for this on 2026-12-23. Until then only an issue
labelled `Effort 13 - Epic`, more than one pull request can deliver, was split.
Such an epic is still always split: every queue sends it to refinement
(`archon-pbi/scripts/epic.mjs`), and the gate never moves it to Todo. The
session decides whether an issue is composite and where to cut it, by the
rules in `refine-spec.md` under "Split a composite issue". One behavior with
several examples stays whole, and so does a combined housekeeping issue.
quick-pbi and the plan flow do not split a composite issue.

The session writes the cut as a plan, and `archon-pbi/scripts/slices.mjs` does
every GitHub write. It refuses a plan, before anything is filed, when:

- a line of the original request goes to no slice, is not marked as context and
  is not dropped with a reason,
- an acceptance line or example of an existing spec is not in the slice that
  takes it, word for word,
- a slice needs one that is built after it, or
- the plan neither names a last slice whose acceptance line shows the parts
  working together nor says why none has to.

It also refuses an issue whose build has started.

A split is safe to stop at any point (`slices-file.mjs`). The slices are first
filed blocked by the original and marked as unreleased, so no queue takes one
early. The comment on the original, headed `## Split into separate issues`, is
the moment the split stands. Only then are the slices unlinked from the
original and given a supersedes record that names it, which makes dod-guard's
classifier hold the original while they are built. A run that stops before the
comment leaves the original to be refined again, which keeps or closes the
leftovers. A run that stops after it leaves an original that epic.mjs sends
back to refinement, where `slices.mjs finish` writes what is missing. Each
slice also takes over the original's open blockers and the older issues it
replaced. Issues that wait for the original wait for all of its slices.

dod-guard's closure plan closes the original once every slice is delivered
(TychoHenzen/dod-guard#1368). When a slice closed another way, such as a
duplicate, the queues send the original back to refine-spec, which checks
whether anything is missing before it closes it.

Left out of the skill on purpose: peer-session checks, agent retirement,
plugin reload between stages, and the friction log. Archon's run log and fresh
sessions cover the first three, and close's step list replaces the fourth.

### How much work waits

The refine, build and discovery queues stop early when the queues after them
already have enough work. Refinement pays off only once the build queue reaches the
root, and a body refined long before then goes stale and is refined again.
From 23 to 26 November 2026 the CardCleaner refine queue ran 48 times while
build merged about 2 roots a day. Todo grew to 29 roots, #491 was refined four
times, and discovery filed about 85 new issues.

- `pbi-refine-queue` takes no root while `todo_limit` (8 by default) Todo roots
  or more are ready for the build queue. A Todo root whose own branch already
  has work on it counts. A failing Todo body waits too: mending it early only
  lets it go stale again before build reaches it.
- `pbi-discovery-queue` decides no record while `waiting_limit` (16 by default)
  roots or more wait for the refine and build queues together: Backlog roots
  and failing Todo bodies refinement can take, plus Todo roots build can take.
  The records stay undecided in their comments, and a later run decides them.
  That includes drops and tracks, which add no issue.
- `pbi-build-queue` starts no Todo root while `merge_limit` (3 by default)
  roots or more have an open pull request waiting for `pbi-merge-queue`. It
  still resumes In Progress work and a Todo root whose own branch already has
  work on it, so every root it started reaches its pull request. The merge
  queue works on one root at a time, and on CardCleaner each took one to six
  hours to review, fix and merge, while the build queue opened a draft about
  every hour. By 5 December 2026 CardCleaner had 18 drafts waiting, the
  oldest two days old, each going stale as main moved under it.

No count includes a held root, whether it is parked on the owner's question,
blocked by another issue, or held by the classifier for any other reason. The
refine and discovery counts leave In Progress roots out too, while the merge
count is made of In Progress roots, because a root with an open pull request
belongs to the merge queue. A raw count of every Todo item would let held
roots keep the refine gate shut for good, because build could take none of
them, and the mending that would free a failing body would wait behind the
gate. So the reason a gated run gives names both counts, for example "Todo
roots ready for the build queue: 22 of 29 in Todo (7 held or failing
refinement), at or above todo_limit 8". The queues take roots, so a
sub-issue counts only as part of its root. The pick runs no model session. A
gated refine or discovery run reads the Project snapshot, says idle with
that reason, and stops, and so does a gated build run that has no other work
to resume. `pick_only=true` reports the same idle rather than a preview. The defaults sit in each workflow's
`inputs`, so a timer binding with `"inputs": {}` gets them. Set
`--input todo_limit=<n>`, `--input merge_limit=<n>` or
`--input waiting_limit=<n>` to change them.

### The spec flow

Each queue takes a `flow` input, `plan` by default. Set `"flow": "spec"` in
the `launch.inputs` of a repository's refine, build and merge bindings
together. On the spec flow refinement settles design only: refine-spec
(`archon-pbi-step/commands/refine-spec.md`) writes examples of what a player
or user observes, each with the design line it rests on and why it matters,
plus the design decisions the sources left open. It writes no files, tasks
or step plans; implementation decides those.

The body carries a `<!-- archon:spec kind=... -->` marker, and refine-spec
decides the kind first. Every kind gets checkboxes under
`## Acceptance criteria`, which are what the build delivers and what
complete-pr checks before it merges. A spec with no checkbox goes back to
refinement and is never built.

A `chore` changes nothing a player or user observes, which includes
performance work whose only result is a measurement. Its criteria are
things a maintainer can check, it has no examples, and it rarely has a
question for you: the gate step moves it straight to Todo, and the plain
build described below delivers it. A chore never takes the test-first
build, because that build needs examples that fail on today's code and a
chore has none. Issue #30 in the write-off repository was a frame-time
chore built test first, and that build took 37 turns and left the frame
time slower.

You never approve a spec's text. Instead, refine-spec asks you the design
choices that are yours to make: a choice that changes what a player or user
sees, that no source settles, and that has two or three options which each
fit the request. It writes at most four such questions under
`## Questions for the owner`, each with an explanation, its options and the
one it recommends, and writes the rest of the body as if you took every
recommendation. The explanation says what the issue is for, what is still
open and what the choice changes for you, because you read each question
alone, often weeks after you last saw the issue. Before 2026-12-12, a
question was one sentence of at most 200 characters with no explanation.
The question on archon-home #126 was written that way, and you could not
tell what it asked without opening the issue. refine-spec decides every
other choice itself and records it under `## Design decisions`, as it
always has. A spec with no question goes straight to Todo without asking
you anything, and most specs are like that. When setting that Status fails
for a reason that passes by itself, such as a lost connection, HTTP 502 to
504 or a machine short of memory, the gate step tries five times in all, with
pauses of 2, 8, 30 and 60 seconds, and only then stops as blocked. Any other
failure, such as a missing permission, stops it at once.

A spec with questions waits for your answers. The gate step
(`archon-pbi/scripts/questions.mjs`) checks the questions' shape, parks the
issue, and starts `pbi-ask`, which shows you each question on its own,
under the issue's title and a link to it and with its explanation, as a
one-tap choice with the recommended option marked and an Other choice for
your own words. Once you answer the last one, `pbi-ask` posts all your
answers in one comment and lifts the park. The next refine-spec run writes
each answer under `## Design decisions`, changes whatever rests on an
answer that differs from its recommendation, and removes the questions.
You answer one round per issue: a spec that still has questions after
that round stops at the gate, and refine-spec decides them itself.

Before 2026-12-05 the gate asked you to approve each feature's whole
`## Examples` section, often 5,000 characters, while the choices that
shaped it sat under `## Design decisions`, where refine-spec had made them
itself.

The classifier treats a spec body as unrefined, because a spec has no step
plans. `archon-pbi/scripts/spec.mjs` makes an exception, so the build
queue can take the spec, when the only thing missing is the step-plan
records, the body has criteria, and no question is open. The refine queue
counts the roots parked on your questions as waiting work, so it stops
refining once those and the roots ready for build reach `todo_limit`.

refine-spec writes each example about behavior that today's code gets wrong
or lacks, so that the test written for the example can fail on its first
run. refine-spec puts behavior that must keep working on an acceptance line
starting `Keeps:`, and a measured result on a line starting `Measured:`. It
never writes an example that only says every check passes. A look that only
a rendered frame shows, such as a colour or a fade, stays an example even
though no test can see it: the test-first build makes it without a test,
and the render check judges it from frames of the game. No stage or
resolver may loosen a result the request states unless it has first asked
the owner (`archon-pbi/stage-rules.md`,
`archon-pbi-step/commands/resolve.md`).

The queue keeps a root on the plan path whatever the flow when the root
already carries dod-guard's step plans, a handoff or another structured
record, because submit-draft-pr and complete-pr read those records too. It
does the same for a root with sub-issues, because complete-pr's ordinary
path delivers only an issue with none. Every other spec root takes one of
two builds in its next-ticket step:

- The plain build delivers a chore in any repository, and a feature, design
  or bug in a repository that `TEST_FIRST` in `archon-pbi/scripts/tdd.mjs`
  does not list. First,
  `plain-cli.mjs start` checks that the checkout is clean, claims the issue
  and checks out the issue's `codex/<n>-<slug>` branch, using
  `build-start.mjs`, which the test-first build also uses. Then one
  implementation session (`archon-pbi-step/commands/implement.md`, medium
  tier) builds every acceptance criterion, adds a test for each example,
  runs the gates and commits. Last, `plain-cli.mjs finish` checks that the
  session left the branch checked out, clean and ahead of its base, and
  pushes the branch. If the session left uncommitted changes, finish blocks
  the root and leaves the changes untouched, and `settle` then keeps them on
  a `kept/` branch (see the pbi queues section above), so the next build
  starts from the branch's last commit. When the session commits and then stops blocked, finish
  never runs, so `settle` pushes those commits at the stop, and the next
  build's start pushes any that are still only on the local branch before it
  checks the branch out, or puts them on a `kept/` branch when GitHub's copy
  moved on too.
- The test-first build delivers a feature, design or bug in a repository
  that `TEST_FIRST` lists (`archon-pbi/scripts/tdd.mjs`, `tdd-cli.mjs`).
  It lists none since 2026-12-16, when the owner moved
  `TychoHenzen/write-off` to the plain build because each test case took
  about 50 minutes. To turn the build on for a repository, add it to
  `TEST_FIRST` and its test commands to `PROFILES` in the same file.

Both builds then pass the render gate (see "The render gate" below) and end
at the same submit session, which opens the draft pull request on the
ordinary path. The test-first build runs these steps:

1. Start checks out or creates the issue's `codex/<n>-<slug>` branch. It
   marks every example whose closing commit (trailer `Example: E<n>`) is
   already on the branch as done, and counts each open example's passing
   cases from their `Cycle: E<n>` trailers, so a stopped build resumes where
   it left off.
2. The example loop, `pbi-tdd-example`, runs one turn per round. Three
   sessions take the turns, a tester, an implementer and a refactorer, and
   each lasts the whole build (`context: same`), so it remembers its own
   earlier turns. Before every turn a script writes a brief under
   `pbi/tdd/<n>/turns/` that says what the other two did since that role
   last acted, and why its last try was thrown away, if it was.
   - The tester adds one test case per turn: one `[Fact]`, one
     `[InlineData]` row or one new scene in `Game/Smoke/`, tagged
     `[Trait("Example", "E<n>")]`, and changes nothing outside `UnitTests/`
     and `Game/Smoke/`. On the same turn the tester rewrites or removes
     every existing case that the issue makes wrong, and tags each
     rewritten case with the example. The tester lists the rewritten and
     removed cases, each with its reason, in the `retired` field of the
     turn's declaration. Before 2026-12-07 no role could change an old
     test, and write-off #128 was parked because its old tests expected
     what the issue removes. A script keeps the tester's turn only if the
     turn adds no more than one case beyond those it removes, gives a
     reason for every existing test line it changed, and leaves at least
     one test failing, with every failing unit test tagged with the
     example. The script also keeps the turn if the test fails to compile
     because it uses names the code does not have yet. The script commits
     the red test locally, with the tester's reason in the commit message.
     When the example's passing cases pin everything it says, the
     tester declares it covered instead, and the script pushes an empty
     commit with the trailer `Example: E<n>`. When only a rendered frame of
     the game can show what is left of an example, such as a colour or a
     fade that a shader draws, the tester declares it `frame` instead and
     changes nothing. The implementer then builds the example with no
     failing test, under the same checks as any other change, and the
     script commits it with the trailer `Example: E<n>`, which closes the
     example with no refactor turn. The render check judges it from frames.
     Before this turn existed, write-off #126's fade was moved to a
     `Measured:` line that no stage builds, and its pull request opened
     without the fade.
   - The implementer writes the least code that makes the case pass and may
     not touch the tests. It may hand a test that asks for too big a step,
     or one that an existing test contradicts, back to the tester, and the
     script then throws the red test away. A
     script keeps the implementer's change only when the formatter, the
     build with warnings as errors, every test with the coverage gate and
     the smoke run all pass, then commits it with the trailer `Cycle: E<n>`
     and pushes.
   - Some tests compare the code's output with a saved expected-output
     file, such as the ship that seed 1234 generates, which write-off keeps
     in `UnitTests/Generation/Snapshots/seed-1234.json` (`saved` in the
     profile). No session can write that file for code that does not exist
     yet, so when the example changes what it holds, the tester quotes in
     `rerecord` the words of the issue that call for the change, and the
     script checks that the issue holds them. When a gate then fails on the
     implementer's change, the script runs the repository's own record
     command (`record` in the profile), which writes every saved file again
     from the new code, and runs every gate again. It keeps the recorded
     files only when the tester named such words for the example and every
     gate passes, and then commits them with the implementer's change. That
     commit names each recorded file and quotes the issue's words, so the
     pull request shows the new file and its reviewer reads why it changed.
     When no words were named, a change to a saved file still fails the
     turn and is thrown away. Before 2026-12-11 no role could record such a
     file, and write-off #138 was parked twice because adding a galley
     changed seed 1234's ship. write-off has no record command yet, so
     until it adds `tools/snapshots/record.mjs`, the record fails and the
     turn is thrown away as before, with the command's error in the brief.
   - The refactorer then removes the worst smell in the branch's production
     code with one refactoring, moving toward a known design pattern only
     where the code already shows the smell that pattern removes, or it
     changes nothing. The refactorer may refactor the tests too, as long as
     every case still expects what it expected. A script keeps the
     refactoring only if it leaves the same number of unit test cases and
     smoke scenes and every gate is green, and then pushes it. Before
     2026-12-07 the refactorer could not touch a test, so it had to skip
     any rename that the tests call.

   Every command a check runs, the formatter, each CI gate and the
   tester's build and test runs, has a time limit of its own
   (`GATE_LIMIT_MS` in `archon-pbi/scripts/tdd.mjs`, 30 minutes). A command
   that runs past it is stopped, and the turn is wrong with a reason that
   names the command, says it ran out of time and after how long, and shows
   the last lines of its output, so the role's next try is told why. The
   check node's own limit in `pbi-tdd-example.yaml` is 4 hours 45 minutes,
   above nine commands at their limits (an implementer's formatter and
   gates, the record command, then the formatter and gates again), so
   Archon never ends a check that is still within them. A command that runs
   out of time is ended together with every process it started, so a test
   host or Godot does not keep running into the next try. Before 2026-12-11
   the node had 20 minutes for all of a
   turn's gates together. On a busy machine the gates of write-off #141's E7
   took longer, Archon failed the run, and the next run threw the turn's
   work away as a failed try. That happened twice, after turns of 61 and 29
   minutes, and the issue was parked.

   The tester and the implementer each get three tries per turn in their
   own session, and each try is told why the last one was thrown away. A
   test handed back counts as one of the tester's tries. A role that runs
   out of tries, or a session that says the example cannot be done as
   written, blocks the root. A refactorer that fails twice is skipped,
   since the code it started from is green. An example gets at most three
   passing test cases (`MAX_CYCLES` in `archon-pbi/scripts/tdd-shared.mjs`).
   Once the third has passed and been refactored, the workflow closes the
   example with an empty commit carrying its `Example: E<n>` trailer,
   comments on the issue that it stopped there, and goes on to the next
   example, so the root still reaches its pull request. A start that finds
   an example at or over the limit on a stopped run's branch closes it at
   once. Write-off #68 spent ten cycles and over seven hours on one example
   before this limit existed.
3. Finish checks that every example is closed, the checkout is clean and
   origin holds the head. When the build left uncommitted changes, or the
   push failed, finish blocks the root and leaves the checkout as it is, and
   `settle` then keeps the changes on a `kept/` branch and pushes the
   branch's commits, as after the plain build. Before 2026-12-13 finish
   reset the checkout to GitHub's copy of the branch, so the edits and any
   commit GitHub had not received were gone, though the report named them.
4. Submit opens the draft pull request on the ordinary path: a spec issue
   has no handoff, and criterion `E<n>`'s evidence is its closing commit,
   together with the render check's comment when the implementer built the
   example for the render check with no test. A
   `Keeps:` line's evidence is a passing test that submit names, unless its
   whole claim is about GitHub state, such as a comment that must stay in
   place: no test shows that, so submit reads the issue's comments with
   `archon-pbi/scripts/github-keeps.mjs`, ticks the line when the comment is
   there and holds what the line says, and the draft names the comment it
   read and what it held. When the comment is gone, the line stays unticked
   and submit's summary names it. A `Measured:` line's evidence is its
   command's output at the head. After a plain
   build, submit takes each criterion's evidence from the tests and
   commands the implementation session named, run again at the head.

The scripts judge the checkout, not what a session says. Sessions are not
allowed to commit; if one does, the script resets the commit, leaves its
changes in the working tree and judges them with the rest. Archon retries a
session that fails for a transient reason; one that fails outright ends the
example loop, as it ends next-ticket's task loop. The turn then counts as a
failed try, its changes are thrown away, and the root is blocked for the
resolver. The role sessions start fresh in the next build of the same root,
which picks up from the branch's trailers.
From the draft pull request on, the merge queue treats the root like any
other: one review, one fix pass, then the merge.

### The render gate

On 2026-12-05 the owner of write-off found that more than 30 PBIs had been
merged while the game still looked like its first prototype. Every build had
passed its tests, and no step had ever looked at the rendered game. So in a
repository with a render profile (`RENDER_PROFILES` in
`archon-pbi/scripts/render.mjs`), a feature, design or bug reaches its draft
pull request only once frames of the real game show what its examples say a
player sees. Only `TychoHenzen/write-off` has a profile, and its capture tool
is `tools/godot-capture/capture.mjs`. A chore skips the gate, and so does
every root in a repository with no profile.

1. The command `render-cli.mjs start` checks out the merge base of the
   issue's branch and the default branch in a worktree of its own under the
   system's temporary folder, with each submodule at the commit that the base
   records. It checks out the default branch in a second worktree, without
   submodules, and the capture tool runs from that second worktree for both
   the base and the branch. A branch cut before the tool landed has no copy
   of it, and a build that can change any file must not be able to change
   the tool that judges it, so the tool comes from the default branch. The
   start command first removes any worktree that a crashed run left behind,
   reads which shot keys that tool knows from its scene script (`reader` in
   `RENDER_PROFILES`, read by `shot-keys.mjs`) into `shotKeys` in
   `state.json`, and writes the issue's examples to
   `pbi/render/<n>/examples.md`. When the script uses a shot, or a value it
   reads a key of, in a way the reader cannot follow (a loop over it,
   `keys()`, or a key read through a variable), the command stops with a
   message that names the line, because a partial list would refuse a key
   the tool knows. In a repository with no render profile it skips the gate
   before it reads anything from GitHub.
2. The show session (`archon-pbi-step/commands/show.md`, medium tier) reads
   the examples and the branch's diff and writes up to 12 camera shots. It
   then runs `render-cli.mjs capture`, which renders every shot from the base
   and from the branch with the capture tool. Each side runs the Godot
   version that its own project pins (`engineOf` in `render.mjs`), so the
   commit that upgrades Godot renders its base with the old engine and its
   branch with the new one. The capture runs at a fixed frame rate, so the
   same commit and shots give byte-identical frames. Before it renders, the
   command refuses a shots file in which a shot uses a key that the default
   branch's tool does not read, at the top of a shot or inside another key
   such as `wreck`, because that tool ignores such a key and every frame would
   come out the same before and after (write-off#145). It stops with one
   error that names each such shot and key and says how to go on: reach the
   game's state with keys the tool knows, such as a debug input action
   through `press`, or land the new key in a pull request of its own first.
   The tool stays the default branch's, so a key counts once it has landed
   there. The session may move the camera and render again, four times at
   most. The session may not change the checkout, and the finish step checks
   that it did not.
3. The look session (`archon-pbi-step/commands/look.md`, large tier) sees
   only the examples and the frames, never the code or what the show session
   said. It judges each example as `shown`, `missing`, or `offscreen` when no
   still frame could show it, such as an error line in the log.
4. `render-cli.mjs finish` checks the look session's verdict against the
   frames. An example counts as shown only when the frames it cites differ
   between the base and the branch, and `offscreen` needs a reason. A
   feature or design needs at least one example shown, while a bug may be
   fixed with nothing on screen. The finish command comments the verdict on
   the issue, starting with `<!-- pbi-render passed -->` or
   `<!-- pbi-render held -->`, and names the folder that holds the frames.
   It also names each shot that the capture refused during the run, with the
   key, whether the build passed or not, so that the next build does not look
   for the fault in the game. It removes both worktrees whatever happened.

When the verdict fails, the finish command blocks the issue, so no draft
pull request opens, and the resolver reads the block to decide what happens
next. The resolver sends the issue back to `next-ticket` with the examples
that the frames do not show. It never sends the issue to `refine` to weaken
an example, because only the owner may loosen what an issue asks for. While
the newest verdict on the issue is held, the issue takes the plain build
(`buildOf` in `spec.mjs`). A test-first build would do nothing there,
because its tester closed every example when the tests passed. The plain
build's one session reads the held comment and the frames, makes the change
reach the screen, and then the gate renders the branch again.

The capture opens a game window for about a minute per render, on the desktop
of whoever runs the queue. A visual change that a later stage makes, such as
the merge queue's fix pass, is not rendered again.

### Discoveries

A stage that meets a defect outside its own PBI records it instead of fixing
it or leaving it unsaid. The stage rules say how: one JSON file per defect in
the run's `pbi/discoveries` folder, with a title, where, the evidence and its
effect. The review sessions record nothing, because review-pr reports what
they find as findings. `close` posts the root's records as one `## Discoveries`
comment on the root, with a list a person can read and the records as JSON,
and labels the root `pbi-discoveries`. Posted records move to
`pbi/discoveries-<n>`, so a `close` that Archon runs again does not read them as new.

`pbi-discovery-queue` decides them:

```bash
archon workflow run pbi-discovery-queue
```

It is a tick and a worker like the other queues ("A tick and its worker"
above). It first counts the roots waiting for the refine and build queues. At
`waiting_limit` or more it decides nothing ("How much work waits" above).
Otherwise it reads every undecided record from the labelled issues and starts
`pbi-discovery-work`, which detaches its worktree at the default branch and
gives up to 20 records to one session.
The session checks each record there and decides by `policy.md`: file a
Backlog issue in add-backlog-idea's layout, track it on an open issue that
already covers it, or drop it with a reason. A script checks every decision
before the first GitHub write, then makes the writes and puts each decision
back into the comment the record came from. An issue with no undecided record
left loses the label. Nobody answers during the run, so a record the session
cannot settle is filed with its open questions, and `pbi-refine-queue` asks
the owner. A filed issue carries one marker per record, so a run that stops
half way and runs again finds it instead of filing it twice.

The session gives every record it keeps a kind and a repository. A defect a
player or user would notice gets an issue of its own. Everything else, such
as CI, docs, tests, smoke checks, tooling and consistency, is housekeeping
and goes into one combined issue labelled `pbi-housekeeping`. The script
refuses a second housekeeping filing in one repository in one run, and any
housekeeping filing while that repository's combined issue is still open and
built, because later runs add their records to the open one as comments. A
combined issue that refinement split, or that another open issue replaces in
its supersedes record, is not built, so it takes no record: the next one is
filed in a new combined issue, which lists the corrections left on the split
one and says where they came from, and takes any that do not fit as comments. A combined issue is filed at 4000
characters or less, so that refinement can quote it whole under its own cap of
8000. The session lists its items, the script keeps the ones that fit in
order, and the records of the rest wait and are added to the new issue as
comments by the next run (#134 was filed at 10773 characters and had to be
split into five issues). A player issue is held to the same 4000
characters, for the same reason: the form tells the session to keep the idea to
300 characters, the context to 2800 and the open questions to 400, and one that
still comes out longer is not filed. The script does not cut it or refuse the
file: it leaves that decision's records undecided, so the next day's run writes
the defect up again, files the run's other decisions as usual, and names the
write-up in its report under `tooLong` with its title, length and the limit. A
comment on a combined issue that refinement has already moved past Backlog does not
change its refined spec, so whoever builds or reviews that issue reads the
addition in its comments. A defect in dod-guard is filed in
`TychoHenzen/dod-guard` and one in this pack in `TychoHenzen/archon-home`,
never on the product's board, and its decision names that repository. The
owner set these rules on 2026-12-04. Before then the queue ran every four
hours on the write-off game's repository and filed every small finding as its
own issue, and more than 25 of those issues were closed within four days
without any change a player could see.

### Upkeep

`pbi-upkeep-queue` feeds the repository's open Dependabot alerts into the
queues, once a day:

```bash
archon workflow run pbi-upkeep-queue
```

It runs in the repository's own checkout and builds no worktree: it reads
GitHub's alerts and writes issues and comments, and changes no file.

It files one Backlog issue per package and manifest, in add-backlog-idea's
layout, labelled `pbi-upkeep`. `## Context` lists each alert with its
advisory, severity, vulnerable range and first patched version. An issue body
is held to 4000 characters, so refinement can quote it whole. A package whose
alerts do not fit is filed as as few parts as the limit allows ("part 1 of 4"
in each title), each alert in full in exactly one part, most severe first, then
lowest alert number. Every part says the other parts hold the rest, and that
one upgrade usually fixes them all, so the others can be closed once one part
is built. A split package still counts as one package toward the run's limit. A new alert
on a package whose issue still waits in Backlog goes there as a comment
instead. Once that issue has left Backlog its scope is settled, so the alert
gets an issue of its own that names the open one. Each
run takes the most severe packages first, then the oldest, up to 10. No
session runs: the alerts and the issues already filed decide everything.

Every filed alert is marked twice on its issue: in the body, and in a
`## Dependabot alerts` comment the queue posts before the issue reaches
Backlog. refine-backlog-item rewrites the body but never another comment, so
the comment is the record that lasts. A run that stopped between the two
finds the body marker and posts the comment. An alert marked on any issue,
open or closed, is never filed again. The report names alerts still open
behind a closed issue; dismiss the alert on GitHub to drop it for good. Only
comments from the owner, members and collaborators count, so nobody else can
hide an alert from the queue.

Reading the alerts needs more than gh's default login: a classic token needs
the `security_events` scope (`gh auth refresh -s security_events`), a
fine-grained one Dependabot alerts read access. Preflight stops with GitHub's
message when it cannot read them, rather than reading that as no alerts.

### Follow-ups

A result that only a merged fix can show, such as "the next daily review over
an evening with several working runs shows no pick timeouts", cannot be shown
by the pull request that carries the fix, so a pull request cannot wait for
it. Such a result lives in a **follow-up**: an issue that changes no code,
that no queue refines or builds, and that `pbi-follow-up-queue` checks (owner,
2026-12-13, on #145: "the queues check it, meaning once the fix merges, a
queue runs its command and closes it or asks you"). #121, which follows #89, is
the model:

- a line that starts `Follow-up of #89` (or `Follow-up of owner/name#89`),
  which names the issue it follows;
- the words "changes no code";
- one checklist line that starts `Measured:`, with the command that prints
  the result in one pair of backticks.

`archon-pbi/scripts/result-follow-up.mjs` reads that shape. A root on the
Project that has it is no root of the refine, build or merge queue
(`route-queue.mjs queueOf` says "follow-up"), whatever its Status or any reply on
it, and the Pipeline page lists it as queued for the follow-up queue, not as
stuck. A body that lacks any of the three parts is an ordinary issue.

```bash
archon workflow run pbi-follow-up-queue
```

It is a tick and a worker like the other queues ("A tick and its worker"
above), run once a day by a binding or by the dispatch run's `follow-up`
stage. The tick reads the Project, then the issue each follow-up follows and
the follow-up's own comments. A follow-up is due once the followed issue has
closed. One that the queue already asked the owner about, or that waits on a
question to the owner, is not. Output that can show nothing yet leaves a
follow-up for the next day, so a run with nothing due ends there and costs no
worktree. `pbi-follow-up-work` then moves a worktree to the default branch and
runs approved measurements with fixed arguments. Supported reads are
`gh pr view N --json state`, `gh issue view N --json closedAt` (one field
from state, closedAt or mergedAt), `gh run list --json conclusion,status,workflowName`
and archon-home's daily review collect command. The worker takes the repository
from the queue. An unsupported measurement stays unverified. One fresh
session reads each line and its output and writes a verdict for each
follow-up, judged by the line's own words and never loosening its bound
(`archon-pbi-follow-up-work/commands/judge.md`):

| Verdict | The output | The script then |
| --- | --- | --- |
| `shown` | covers the situation the line names, and the result holds | comments with the command and the lines that show it, closes the issue as completed and sets it Done, and asks nobody |
| `missed` | covers the situation and the result did not come | asks the owner, in a question that quotes the line and the output, and leaves a record |
| `not-yet` | cannot show it yet, such as a quiet evening | writes nothing, and the next day's run checks again |

A `shown` or `missed` verdict carries an excerpt of the output, and the script
refuses every verdict of the run, writing nothing, when an excerpt is not in
the output word for word or the command timed out or printed nothing. An
excerpt can contain one literal fragment, or several in source order with a
standalone `[...]` line at each gap. Quote whole words and numbers. A
follow-up still `not-yet` when `ask_after_days` days have passed since the
followed issue closed is asked about too. The default is 14, a starting value
the owner has not yet confirmed. The question goes through `askOwner`, which
parks the issue and puts the question in Archon's attention queue. The record
(`## Follow-up result not shown`) means the queue asks about an issue once:
whatever the owner answers, the owner closes it or files the fix. A question
that could not be asked leaves no record, so the next run asks again.

A follow-up that is not on the Project board is not seen, so #121, which the
owner filed by hand and keeps off the board, stays the owner's to close. A
follow-up's command runs as written, the way a build runs a `Measured:` line's
command, so only issues on the owner's own Project count.

Refinement and the build file a follow-up, so that a pull request never
carries a line that only the merged code can show (#163). Before that, the
refine command told refinement that no later step checks a `Measured:` line,
and the merge check refuses a pull request with any unticked line, so #89's
pull request #108 stopped at the merge until the owner moved its last line to
#121 by hand. A result belongs in a follow-up when no command run at the pull
request's newest commit can print it, because it needs the merged code running
in normal use, such as a later daily review. A `Measured:` line that a command
prints at that commit is still run and judged, a value outside its bound is a
failure that stays on the line, and a look is never a `Measured:` line. A
session judges which kind a result is, and treats one it cannot place as
printable at the commit. `archon-pbi/scripts/result-follow-up-file.mjs` does
the filing, from a JSON file with `what`, `command` and `words`, the owner's
bound word for word, so every follow-up has the shape above:

| Stage | Command | What it does |
| --- | --- | --- |
| refine-spec | `file` | files the follow-up of the issue (`Follow-up of #N: <what>`, no labels), puts it on the Project in Backlog and comments `## Result moved to follow-up #M` on the issue. The spec has no example or line for the result, and its `## Out of scope` carries the printed bullet that names the follow-up. `move` takes its place when the body already holds the line. |
| submit | `move` | does the same for a `Measured:` line it reaches that only the merged code can show, also takes the line off the issue's checklist and, with `--pull`, the pull request's, which the merge check compares line by line, and adds the bullet to the issue's `## Out of scope`. It asks nobody. |

The follow-up's own body ends in a hidden mark with the issue's number and a
short key of the words, and the comment on the issue carries a second mark with
the follow-up's number. A run that stopped halfway, at any step, run again with
the same arguments, finds its follow-up by the mark in its body (a read of the
repository's issue list, which shows a new issue at once, where a search can
lag), posts the comment if it is missing, and files no second one. The follow-up
is on the Project before the line leaves a checklist, so a Project failure
leaves the line where it was. A `move` takes a line only when the `words` are
its whole bound, after its `Measured:` label or after the command it names, so
a shorter bound is refused and no part of the owner's bound is dropped. The
build (`implement.md`) leaves such a line alone and names it in its summary,
and does not report blocked for it.

### Metrics

`pbi-metrics` records what the queues delivered as Archon metrics, so the
console's Metrics page and `archon metrics` show them:

```bash
archon workflow run pbi-metrics
archon metrics --since 7d
```

It uses the names the bundled sdlc pack records, which is why that pack's
cards and row names show the pbi queues' numbers with nothing more to
declare:

| Metric | One record per | At |
| --- | --- | --- |
| `sdlc.prs_opened` | delivery pull request | its creation |
| `sdlc.prs_merged` | merged delivery pull request | its merge |
| `sdlc.prs_abandoned` | delivery pull request, 1 when it closed without merging and else 0 | its close, merge or creation |
| `sdlc.pr_merge_rate` | merged or closed delivery pull request, 1 when merged | its merge or close |
| `sdlc.issues_built` | issue with a delivery pull request | its first one's creation |
| `sdlc.issues_merged` | issue with a merged delivery pull request | that merge |

A delivery pull request is one from a `codex/<issue>-` branch in the
repository itself. That counts a PBI a person delivered in a session of
their own too, because neither GitHub nor Archon's run listing says which
pull requests a queue opened once the runs are gone. A window counts a
record by its time, so a pull request opened before the window and merged
inside it counts as merged there and not as opened.

The queues keep no record of their own, so every run reads the pull requests
from GitHub again and records its whole window, 90 days unless `since` says
otherwise. Archon keeps the latest record per metric and subject, and deletes
a record with the run that returned it. So start `pbi-metrics` more often
than the install's retention days, once a day for example.

Each record names the queue runs that worked its issue, each tick and its
worker run (`pbi-build-queue` and `pbi-build-work`, for one), and the page's
known cost is the cost of those runs. They are read
from Archon's run listing: the `roots` in a run's report, or the issue its
pick took while the run is still going. A run that Archon has deleted
names nothing any more, so the cost of work older than the retention days
reads low, and the cost per pull request is a floor.

`pbi-metrics-test-value` records the two counts behind the "Useless tests"
card, `sdlc.tests_added` and `sdlc.tests_unprotective`, for each delivery
pull request merged since its `since` input:

```bash
archon workflow run pbi-metrics-test-value --input since=1d
```

It starts the Codex-compatible copy of Archon's `archon-metrics-test-value-judge` once per pull
request, on the `large` tier, so the window sets the cost. The judge reads
the pull request through the forge plugin and has no tools. Both counts name
the judge as `test-value-judge:archon-<version>`. A pull request whose judge
run failed has no record and is listed in the `emit` node's `skipped`. The
sdlc pack's calibration workflow scores a judge named by a hash of its
files, so it does not vouch for these counts, and the card says "not
calibrated".

The sdlc pack's other metrics are not recorded: review rounds, lead time,
build rounds and questions per issue come from that pack's own work items,
which the pbi queues do not keep.

### Timer bindings

Each queue runs from its own binding in `~/.archon/triggers/`. Give each
queue its own resource, capacity 1 and overlap `skip`, so a queue never runs
beside itself while the three queues run side by side on different roots. A
tick's binding must ask `isolation: default`, not `worktree`: the tick's own
`worktree: enabled: false` does not outrank the binding's isolation. Archon
0.19.0 refuses to start such a binding ("Workflow 'pbi-build-queue' requires
in-place execution."), so every fire of it fails and none runs. On 2026-12-14
a probe workflow with `worktree: enabled: false` was fired through two
bindings in a throwaway Archon home: with `isolation: default` it ran in the
repository's own checkout and `git worktree list` showed no new entry, and
with `isolation: worktree` no run started. Archon builds the worker's
worktree itself, whatever the binding says. `daily-review` puts a `problem`
on the binding of a queue that runs in place when it asks `worktree`, and the
trigger files of the owner's existing queue bindings have to change from
`worktree` to `default` before this pack is installed. `pick` also goes idle when another live run of the same
queue exists, which covers a run started by hand. For example:

```json
{
  "version": 1,
  "sourceInstanceId": "<repo>-pbi-build-queue",
  "binding": {
    "bindingId": "<repo>-pbi-build-queue",
    "bindingRevision": null,
    "hostId": "local",
    "runAsUserId": "<your Archon user id>",
    "resource": "pbi:github.com/<owner>/<repo>:build",
    "capacity": 1,
    "overlap": "skip",
    "launch": {
      "cwd": "<the repository's checkout>",
      "workflowName": "pbi-build-queue",
      "inputs": {},
      "isolation": { "kind": "default" }
    }
  },
  "schedule": { "intervalSeconds": 1800, "runAtLoad": false }
}
```

On Windows a binding fires from a scheduled task that runs
`archon trigger fire --config <binding file>` on the binding's interval.
BeeHAIve creates those tasks; `archon trigger schedule install` manages only a
macOS LaunchAgent. The task reads the binding file each time it fires, so
pointing an existing binding at a pbi queue means changing its
`workflowName`, `inputs` and `capacity`, and its task keeps firing it. Check
the first fire after such a change with `archon trigger list` and
`archon trigger inspect <receipt>`, since Archon keeps its own record of each
binding. A new queue, such as refine, needs a binding file and a task of its
own. `pbi-discovery-queue` takes the same shape with resource
`pbi:github.com/<owner>/<repo>:discovery` and 86400 seconds, once a day,
since it only decides what the other three found and its combined
housekeeping issue collects a day's records at a time.
`pbi-follow-up-queue` takes resource `pbi:github.com/<owner>/<repo>:follow-up`
and 86400 seconds, once a day, since a follow-up's result is read from a daily
review or a similar report. `pbi-upkeep-queue` takes resource `pbi:github.com/<owner>/<repo>:upkeep` and
86400 seconds, once a day. `pbi-metrics` takes resource
`pbi:github.com/<owner>/<repo>:metrics`, 86400 seconds and no worktree
isolation, since it reads GitHub and Archon and no checkout.

### The dispatch run

A repository can start all of its stages from one timer instead of one timer
for each. `pbi-dispatch` is a tick, like the ticks the queues run. It runs in
the repository's checkout without a worktree, it is not given a root to work
on, and it changes nothing in the checkout. Each fire of it decides which of
the repository's stages need a run and starts those through
`archon trigger fire --binding <file> --no-item`, the same binding file the
stage's own timer used to fire. So a stage keeps its resource, its capacity,
its overlap rule and its inputs, its runs are top-level runs, and
`daily-review` and the console list them as they listed the timer's runs. The
dispatch run does none of a stage's work.

The stages are the bindings in `~/.archon/triggers/` that start
`pbi-merge-queue`, `pbi-build-queue`, `pbi-refine-queue`,
`pbi-discovery-queue`, `pbi-follow-up-queue`, `pbi-upkeep-queue`, `pbi-metrics`,
`worktree-cleanup` or `daily-review` from the dispatch binding's own `cwd`. Their timers are
removed, because the dispatch run now fires them, and their files stay,
because it reads them. The `stages` input of the dispatch binding narrows the
list to the names it gives (`merge`, `build`, `refine`, `discovery`,
`follow-up`, `upkeep`, `metrics`, `cleanup`, `review`), so leaving a name out switches that
stage off. A name that no binding here starts is an error that fails the run,
so a stage is never lost without a sign.

The merge, build and refine queues start only when their pick step finds a
root for them to work on. The dispatch run asks that pick with
`--pick-only=true`, in the order merge, build, refine. It therefore reads what
the queue's tick would read, and the first pick that has to read the whole
Project saves the snapshot the others use (`pick-queue.mjs`). If a pick fails,
the dispatch run starts that queue anyway, because the queue's own tick will
make the decision again.

A queue that finds no root still starts once an hour. The dispatch run starts
it as a heartbeat, because a tick does some work that a pick cannot see. The
build queue sweeps parked issues with `reask`, the merge queue applies its
closure plan and merges dependabot's pull requests, and each queue sends the
idle alert that tells the owner it held ready work back. None of that work is
put off by more than an hour, and an hour is within the two hours for which a
saved snapshot is trusted.

The other stages start when the interval in their binding's `schedule` has
passed since the dispatch run last started them. They count as due five
minutes early, so a daily stage does not drift by the length of one dispatch
interval each day. If the dispatch run has never started a stage, it waits one
interval after it first sees that stage's binding before starting it. So
installing the dispatch run does not start all of a repository's agent stages
at once. The run keeps a record of the last start of each stage, one file for
each repository in `archon-pbi/dispatch` under `LOCALAPPDATA`,
`XDG_CACHE_HOME` or `~/.cache`, or in the folder `PBI_DISPATCH_STATE` names.
If that record is lost, each stage simply waits one more interval. If it cannot be
written at all, the `fire` node fails, because the interval stages would otherwise
never start.

A queue that the dispatch run starts no longer fires its own binding every
interval, so the ledger behind the Pipeline page (`ledger.mjs`) judges that queue
by the repository's dispatch binding instead. It calls a queue silent when the
dispatch binding has stopped firing, and not when the queue's own binding last
fired long ago. Each fire of the dispatch run deletes the Project snapshots its
previews took, because nothing reads them.

`archon trigger fire` exits 0 even when Archon refuses the start, so the run
reads the receipt it prints. The run records a request as started when Archon
admitted or queued it, or is still preparing it. The run waits three minutes for
each stage's answer and then leaves the start to finish by itself, because a
start that is killed while Archon prepares it stays listed as under way until
someone resets it. It does not record one that the binding's overlap rule
skipped, so the next fire tries that stage again. The run treats any other
receipt as a refusal, and a refused stage fails the `fire` node after the
other stages have started, so the run's log and the daily review show it.

A start that Archon is still preparing after three minutes is recorded as
started, together with the folder where its process goes on writing the
receipt (`dispatch-late.mjs`). The next dispatch run to find that process
ended reads the receipt as it reads a timely one. An admitted or queued start
stays a start. A skipped or refused start is taken back out of the record, which
returns to the start before it, so the stage fires again as soon as it is due.
The `plan` node only reads the receipt to decide the stage. The `fire` node of
the run that finds it saves the record without that start, deletes the folder,
and fails on a refusal, naming the stage and Archon's reason, and no later run
reports it again. A `plan` node that stops first changes nothing, so the next
run finds the receipt. A process that ended
without a readable receipt counts as a refusal.

Before it plans, the run checks how much memory and disk space the machine has
left (`dispatch-room.mjs`). With less than 1 GB of memory and page file, or less
than 5 GB of disk space, it starts no stage and records nothing, and the next
fire checks again. Disk space does not come back by itself, so a full disk also
starts one `pbi-queue-alert`, and another a day later if it is still that full.

Before it starts the stages, the run resets every start on this machine whose
process died while Archon was preparing it (`lost-starts.mjs`), whichever
repository the start belongs to. Archon otherwise lists such a start as under way,
and as a card in the owner's attention queue, until someone resets it by hand.

The run also clears every run on this machine whose process died while Archon
still lists it as running (`dead-runs.mjs`), again for every repository. A
queue counts such a run as live work and starts nothing until it is gone. The
sweep covers the runs that timers and queues start, and never a paused run or
one the owner started by hand. A queue's tick or a dispatch run is abandoned,
because the next one does the same work. Any other run is resumed, at
most three times and at least half an hour apart. If it dies again after that,
it is abandoned: Archon removes its worktree, with any uncommitted changes, and
keeps its branch. So before the abandon the sweep keeps those changes as one
commit on a pushed `kept/<issue>-<commit>` branch, as a stopped stage's edits
are kept, and its log line names the branch and the commit. If the save fails,
or the worktree is not on an issue's branch, the run is abandoned all the same
and the log line gives the reason and names the files that are lost, the first
10 of them when there are more. The same sweep abandons a start that is still
pending and that no process ever took: it ran no node and holds no worktree, and
its queue's next tick starts it again. Archon keeps such a run pending for good,
and two of them stopped the write-off refine queue from 2026-12-22 until someone
abandoned them by hand on 2026-12-27. A worker's start is abandoned after twelve
hours, since it may be waiting behind live work. A tick's start, which is a
queue's or the dispatch run's, is abandoned after one hour. A tick waits behind
nothing, because every binding skips a fire that finds its resource busy, and a
tick left pending has every later fire of its binding skipped: one dispatch
start stopped every Odd Assembly queue for eight hours on 2026-12-28. Neither
sweep runs in a dry run or while the machine is short of memory or disk space.

Here is an example binding for the dispatch run of one repository:

```json
{
  "version": 1,
  "sourceInstanceId": "<repo>-pbi-dispatch",
  "binding": {
    "bindingId": "<repo>-pbi-dispatch",
    "bindingRevision": null,
    "hostId": "local",
    "runAsUserId": "<your Archon user id>",
    "resource": "pbi:github.com/<owner>/<repo>:dispatch",
    "capacity": 1,
    "overlap": "skip",
    "launch": {
      "cwd": "<the repository's checkout>",
      "workflowName": "pbi-dispatch",
      "inputs": {},
      "isolation": { "kind": "default" }
    }
  },
  "schedule": { "intervalSeconds": 900, "runAtLoad": false }
}
```

To move a repository over, install the dispatch binding and its timer first.
Then remove the timers of the stage bindings, with
`archon trigger schedule remove --config <binding file>` or the console's
unschedule, which also withdraws a queued start. To roll back, install those
timers again and remove the dispatch timer. Running
`archon workflow run pbi-dispatch --input dry_run=true` from the checkout shows
what the next fire would start, and starts nothing.

### What a fire reads from GitHub

GitHub gives the owner's token 5,000 charged requests an hour, shared by every
queue and every agent session. A whole Project snapshot is about 200
requests, and on 2026-12-02 three queue runs failed when the fires ran the
budget out. Since 2026-12-07 dod-guard's snapshot sends each read with the
ETag GitHub last answered, and an unchanged page comes back as a 304 that
GitHub does not charge. A fire still made those 200 requests, though, and
in the day to 2026-12-10, 317 of the 420 fires that found nothing to do read
a Project whose every page GitHub confirmed unchanged since the last
snapshot.

So `pick` (`archon-pbi/scripts/pick-queue.mjs` `pickQueue`) first asks GitHub
one GraphQL query (`archon-pbi/scripts/unchanged.mjs`): the newest issue and
pull request update, the last push and the branch count, and each linked
Project's last update and item count. That is the fingerprint. The same query
also reads the watch: the open pull requests, and every Project item that is
not Done with its Status, state, comment count, parent, and its counts of
sub-issues and blockers. When the answer matches the one saved with the
repository's last snapshot, on the same local date and less than two hours
ago, the pick decides from that snapshot. A fire that finds nothing to do ends
there, after the budget check, that query and the preflight's `gh repo view`,
however large the Project.

On 2026-12-14 that was not enough on a busy day. Any change at all made the
fire read the whole Project again, so archon-home's build queue, held by the
merge gate in 22 of its 24 fires, averaged 13 requests a fire, and
write-off's merge queue 14 over 59 idle fires, with a full read of 45 to 49
requests every two hours for the snapshot's age alone (#168). Now a change
makes the fire read the whole Project only when it could give the queue work.
When the answer differs, or the snapshot is two hours old, the pick works out
what changed from the watch (`archon-pbi/scripts/changes.mjs`):

- A branch made or deleted, a change to the open pull requests, an issue that
  closed or reopened, and an item that joined or left the active items read
  the whole Project. A Backlog item that joins or leaves is no change to the
  build or the merge queue. A push that makes no branch, and a change to a
  Done item, read nothing.
- Every other change names the active issues that changed, and the pick reads
  just those in one more query (`archon-pbi/scripts/patch.mjs`): their title,
  body, comments, parent, sub-issues and blockers. It applies them to the
  saved snapshot, and the Status that moved to the issue's Project item, and
  decides again with the classifier on the result. A comment, an edit, a
  Status move, a sub-issue or a blocker linked or unlinked is judged by what
  it does to the classification, not by a list of the changes that matter. A
  fire whose queue is still idle ends there, so it costs the preflight, the
  change query and that one read: 4 requests, not the 13 to 49 of a whole
  read. A fire that finds work in the saved snapshot or in the changed one
  reads the whole Project before it acts, as before.
- A saved snapshot that is two hours old reads every active issue again, so a
  change that no count shows, such as a comment edited in place, is seen at
  most two hours late. That replaces the whole read the age used to cause.
- A change the patch cannot place (more than one page of comments, sub-issues
  or blockers, a sub-issue link whose other end is not an active issue, more
  active issues than one read holds) reads the whole Project too.

A fire that patched the snapshot and found nothing to do saves the patched
snapshot with the fingerprint and watch it looked at, so the next fire does not
read the same issues again (`archon-pbi/scripts/pick-save.mjs`). It keeps the
saved time, so the two hours still count from the last read of every active
issue, unless the fire read every active issue again for the snapshot's age: then
it saves the time of that fire. The three queues of a repository still share that
one snapshot. The build queue's sweep of parked
issues (`reask`) then reads the snapshot the pick left in the run's folder, the
patched one when the pick patched it: a park that waits for an issue the
snapshot holds takes that issue's state from it, so only a wait on another
repository's issue or on a pull request costs one read each fire. A fire that
finds work, or that a change gave work, reads the whole Project before it
acts and saves it for the repository's next fire of any queue. The merge queue
also reads the whole Project while the saved snapshot holds closes to apply.
The snapshots live in `archon-pbi/snapshots` under `LOCALAPPDATA`,
`XDG_CACHE_HOME` or `~/.cache`, or in the folder `PBI_SNAPSHOT_CACHE` names;
`PBI_SNAPSHOT_CACHE=off` makes every fire read the whole Project.

Every script that reads GitHub through `archon-shared/scripts/gh-read.mjs` or
`gh-budget.mjs`, and every closure snapshot, counts its requests
(`archon-shared/scripts/gh-tally.mjs`). When it exits, each such script adds
one line to `github-reads.jsonl` in its run's artifacts folder: the requests
GitHub charges, and the free ones (a 304 and the `rate_limit` read). A closure
snapshot that fails reports none of its requests, so its line marks it
`uncounted` and the daily review says its count is short. A script
a test started adds none. daily-review
sums them per binding. Reads an agent session makes, and those of a
dod-guard script other than the closure snapshot, are not counted.

### The workflows

Every loop body is its own workflow, because the Archon editor shows a loop or
include node only as read-only YAML. Each loop holds a single include, and the
workflow it names opens in the editor as a full graph. Each queue's loop of
roots is the one exception. It holds the pick, the steps loop and the close
directly rather than in a workflow of their own, because that workflow would
nest `pbi-review-judge` one include deeper. The table lists each workflow and
what one run of it does:

| Workflow | One run of it is |
| --- | --- |
| `pbi-refine-queue` | preflight, then one root picked, stepped and closed, then report |
| `pbi-follow-up-queue` | preflight, then the follow-ups whose followed issue has closed collected, and a worker run started for them, then report |
| `pbi-follow-up-work` | the worker of one follow-up tick: the default branch checked out, each due command run, one session's verdicts checked, then each follow-up closed, asked about or left for the next day, then report |
| `pbi-merge-queue` | preflight, then one root picked, stepped and closed, or with no root one dependabot pull request merged, then report |
| `pbi-build-queue` | preflight, then one root picked, swept for parked issues, stepped and closed, then report |
| `pbi-step` | one step: route, owner, the owner's stages, settle |
| `pbi-task` | one next-ticket task: the project's npm dependencies installed first, then the task on its ladder's tier |
| `pbi-review-plan` | one planning round: a fresh planner writes the review questions or corrects the plan the check refused, and the script saves and checks its reply |
| `pbi-review-judge` | one round of the four lens judges, each answering its own questions and judging from them |
| `pbi-review-merge` | one merge-and-build round |
| `pbi-ask` | one question the workflow asks the owner about a held root, then posts the owner's answer back on the root's issue |
| `pbi-metrics` | one reading of the repository's delivery pull requests, recorded as metrics |
| `pbi-metrics-test-value` | one judge run per delivery pull request merged in its window, recorded as test counts |
| `pbi-queue-alert` | one alert that the build queue has held ready Todo roots back for hours, which waits until the owner has seen it |

Only the three queues, `pbi-discovery-queue`, `pbi-follow-up-queue`, `pbi-upkeep-queue` and the two
metrics workflows are meant to be run. A queue starts `pbi-ask` itself, detached and without a worktree,
because a paused queue run would hold its queue and every other issue would
wait behind the question. Archon allows at most three levels of include, which is why each
queue includes `pbi-step` itself rather than
through a shared queue block, and why review-pr's own steps sit in
`pbi-step`. A block's commands live in its own `commands/` folder, because
Archon resolves a command from the folder of the workflow that uses it, and a
folder may hold only one workflow file. The scripts the queues share live in
`archon-pbi/scripts/`: `route.mjs` decides, `queue.mjs`, `pick-queue.mjs`,
`closure-run.mjs` (whose snapshot reads `snapshot.mjs` counts), `ready.mjs`
and `handoff.mjs` read GitHub, `discoveries.mjs`
writes and reads the discoveries comment, and
`pbi.mjs` is the command line the nodes call, and its commands live in
`pbi-pick.mjs` (pick), `pick-checks.mjs` (preflight), `pick-choice.mjs` and `pick-read.mjs`, `pbi-route.mjs` (route, fit),
`pbi-close.mjs` (close), `pbi-settle.mjs` (settle, act),
`pbi-ask.mjs` (question, answer, gate, ask-record) and `pbi-tasks.mjs`
(tasks, next, record, left, status). Its report node is not among them: it has
its own script, `pbi-report.mjs`, which loads no dod-guard (see the top of
this file).

`ledger.mjs` is no queue's step. It answers, for one repository, whether
every open issue is worked by a live run, waits in a queue that will pick it,
waits on a question the owner can see, or is done, and names every issue that
is none of these as stuck, with the reason. It also says whether each queue's
trigger can start a run, and lists pull requests no issue owns. For a running
queue run it reads the run's log and worktree: a step that has logged nothing
for half an hour or has run for three hours, or a run whose current root has
gone three hours with no commit in its worktree, makes the run stalled, and
the ledger says what the step was waiting on. The current root dates from
the run's latest pick: a run takes one root, and one started before issue #85 took roots until a pick found none. It writes nothing. BeeHAIve's
Pipeline page shows it:

```bash
node archon-pbi/scripts/ledger.mjs read --repository=TychoHenzen/CardCleaner
```

Each queue's `fixtures/` dry-run its idle, busy and pick-only paths, a
failed preflight and a failed step, a run that ends after its one root
(`one-issue`) and the next run taking the next root (`next-issue`), and its
own steps: a refinement, a refinement that closed its root, and one that left
its root held; next-ticket and an owner the
build queue never runs; a render gate that passes a build, one that holds a
build back, and one whose capture failed; review-pr, and complete-pr by script and by session;
for the
discovery queue, a pass that files, tracks and drops, and one whose session
stopped; for the follow-up queue, a follow-up closed, one asked about and one left for the next day;
and for the upkeep queue, a pass that files one package and comments
on another:

```bash
archon workflow test pbi-refine-queue
archon workflow test pbi-build-queue
archon workflow test pbi-merge-queue
archon workflow test pbi-discovery-queue
archon workflow test pbi-follow-up-queue
archon workflow test pbi-follow-up-work
archon workflow test pbi-upkeep-queue
archon workflow test pbi-ask
archon workflow test pbi-queue-alert
archon workflow test pbi-metrics
archon workflow test pbi-metrics-test-value
```

These run the installed pack's fixtures. On a branch, run
`node archon-shared/scripts/pack-check.mjs fixtures --only=<name>` instead
(see "Checking a branch" above).

## worktree-cleanup

Every removal Archon makes outside a failed setup is a plain
`git worktree remove`: its own `archon-worktree-cleanup`, its age sweep
`archon isolation cleanup <days>`, and the sweep the Archon server runs when it
starts and every 6 hours after. Git refuses a worktree with initialized
submodules unless forced twice, and Archon initializes submodules in every
worktree it creates. So in a project with submodules Archon removes none of
its worktrees, and the server logs a failure for each on every sweep. That
stays true until Archon changes; no setting skips the server's sweep. Run this
workflow instead of `archon-worktree-cleanup`, from the same kind of binding:

```bash
archon workflow run worktree-cleanup
```

The workflow's script runs Archon's merged cleanup,
`archon isolation cleanup --merged`, and then Archon's age sweep,
`archon isolation cleanup <stale_days>` (14 by default, as the server's sweep
uses). From each result it handles only the worktrees that Archon chose to
remove but that git refused to remove because they have submodules. The script
removes a worktree only when the worktree is clean and unlocked, and every one
of its submodules is clean, has no stash, and has all its commits on a remote.
The script empties those submodule folders and drops the worktree's own
submodule clones, which leaves them as git leaves a submodule that was never
initialized. It then runs the same Archon cleanup again, which removes the
worktree, its local branch and Archon's record of it. The script leaves any
other worktree in place and lists it in the report under `kept` with the
reason, or under `skipped` when Archon itself chose not to remove it, for
example because of uncommitted changes. Neither is a failure.

A folder whose `.git` entry is gone is what a removal that stopped halfway
leaves behind. The report lists such a folder under `orphans` with its path.
The folder is no longer a worktree, so it does not fail the run. The script
leaves it for a person to remove, because the script cannot tell whether its
files are work that no commit holds.

Archon also leaves behind a worktree whose setup failed. While Archon builds a
worktree it locks it with the note `archon: worktree setup in progress`, and a
run that fails during the build, when the workspace times out or the Assets
checkout takes too long, leaves the lock on. Archon keeps no record of such a
worktree, so neither of its cleanups lists it, and git refuses to remove a
locked worktree. On 2026-12-11 six of these stayed on disk in CardCleaner and
write-off. The `launch-failed` node runs after the cleanup and takes, in every
registered repository, each worktree locked with that note. It asks Archon
what became of the run that the folder's name names: Archon names the folder
`task-<workflow>-<first 8 digits of the run id>`. It asks from the repository
that holds the worktree, because Archon finds a run by those 8 digits only among
the runs of the project it is asked from. A worktree whose run failed,
was cancelled, or has no record goes, together with the branch Archon made for
it, when it holds nothing a person would miss: the worktree clean, every
submodule clean, no stash in a submodule, and every commit of the worktree and
of its submodules on a remote. The same checks keep any other worktree, and the
report lists it under `kept` with the reason. A worktree whose run is pending,
running or paused is never removed. Neither is one whose run Archon could not
answer for, whose run completed, or whose folder name names no run, and the
report gives that as the reason. A lock set any other way is never touched. The
node's report has `removed` with each worktree's branch, path and run, `kept`,
and `failed`. The run fails only when git refuses a removal, when the branch
could not be deleted after its worktree was, or when git cannot list the
worktrees of a repository. A registered project whose folder is gone, or is no
longer a git repository (Archon's command line cannot unregister one), is not
such a failure: the report lists it under `kept` with the folder as its path
and the reason.

Archon checks a worktree before it removes it: the merged cleanup asks git and
GitHub whether the branch merged, and a pass lists the project's worktrees.
Archon's merged cleanup checks every registered project, whichever checkout
the binding starts in, and such a check can fail for a moment and work again
on the next run. A worktree whose check failed is not removed. The report
lists it under `unchecked` with Archon's error (one that starts with
`merge check failed:`, or a failed `git worktree list`), and the run still
completes. Archon keeps only the git command of the read that failed and
drops git's message, so the script asks git the same question again, either
whether the branch exists or the repository's worktree list, and the entry's
`git` field holds git's answer: the message git printed, or that the read
succeeds now. When Archon's error names no such read, as with
`merge check failed: Git integration check failed`, the `git` field says so.

Each run saves its check errors to `~/.archon/worktree-cleanup/check-errors.json`,
whichever project's timer starts it. When the next run gets the same error for
the same branch, the check did not clear by itself, so that run lists the
branch under `failed` with a `note` that the previous run reported the same
error, and the run fails. A different error for that branch, or one after a
run that did not report it, counts as a first error again. When the run
cannot save that file, it lists the error under `failed` in the `merged` part
with no branch and fails, because the next run would compare against an older
file. The report of what both cleanups did is still saved.

A project whose whole merged cleanup threw is one line of Archon's error
output, `Error processing codebase: <error>`, and Archon counts it as one
failed. The report lists it under `failed` in the `merged` part with that error
and no branch, next to the worktrees the cleanup cleaned and skipped, and the
run fails.

The report of the `cleanup` node has one part per cleanup, `merged` and
`stale`. The `launch-failed` node saves its own. The `cleanup` run fails only
when a removal fails for some other reason, when a check error repeats, when
the script cannot save its check errors, or when the script cannot read
Archon's output. When one of the script's own git
calls cannot open `~/.gitconfig` because Archon is rewriting the file, the
script retries the call after half a second, up to three attempts in all. The
run fails only when all three attempts fail.

To see whether one worktree would go, without changing anything:

```bash
node ~/.archon/workflows/dod-guard/archon-worktree-cleanup/scripts/cleanup.mjs check --repo=<checkout> --path=<worktree>
```

It prints `removable` and a `reason`. Every check the sweep makes can keep the
worktree, and so can its own branch: when a commit of the branch is on no
remote, `removable` is false and the `reason` names those commits. The daily
review looks at a worktree's commits through the same function, so it names the
same ones.

Every git it runs, and every git inside the Archon it starts, gets
`core.longpaths=true` through the environment. Without it, Git for Windows
cannot delete a path past 260 characters, such as a Godot shader cache under
`.godot/`. Git then drops the worktree's registration but leaves the folder,
and Archon refuses for good to remove a folder git does not know. Archon's own
removals, when a run releases its worktree or the age sweep runs, do not get
this, so `git config --global core.longpaths true` is the fix that covers
them.

Setting `worktree.initSubmodules: false` in a project's `.archon/config.yaml`
avoids the problem for its new worktrees, but only for a project whose runs
never need the submodules. CardCleaner's runs need `Assets/`: the project
does not load without it.

When git switches a checkout to another branch, it leaves each submodule at
the commit it had before. A run that moved its worktree to another root's
branch would then find `Assets/` changed. If the stage stopped there, the
queue would commit that stage's leftover changes, and that commit would
record the old `Assets/` commit, undoing any `Assets/` change the branch
made. To prevent that, every script in these workflows that moves a run's
checkout to another commit, or throws away a stage's edits, checks each
initialized submodule out at the commit the new head records right after the
move, using `archon-shared/scripts/submodules.mjs`. The stage rules tell
each session to do the same after its own switch, merge or pull, and that
includes the merges that dod-guard's complete-pr and conflict-triage scripts
make during the session, since those scripts do not move submodules.

A push needs the same care in the other direction. Git pushes only the outer
repository, so a build that committed new art inside a submodule such as
write-off's `Assets/` used to publish a branch whose art only its own machine
held, and every later review or merge failed its checkout with "not our ref"
(#254). Now every push the scripts make (`archon-pbi/scripts/refs.mjs` and
`build-start.mjs`) first sends each submodule commit that the new commits
record to the submodule's own remote, as a plain fast-forward onto the branch
the submodule tracks (`archon-shared/scripts/submodule-art.mjs`). A commit the
remote already holds goes nowhere. When the art repository refuses, because the
login may not write to it or because its branch moved on, the push stops
before the outer branch goes to GitHub, and the error names the folder and
the commit. A build's own `git push` is covered the same way: the branch step
(`issue-branch.mjs`) installs a `pre-push` hook (`archon-shared/scripts/art-hook.mjs`)
that acts only in that worktree. A repository that sets `core.hooksPath` or
has a `pre-push` hook of its own keeps it, and the step's note says the
session's own push is then unchecked.

A switch leaves `node_modules` as it was too, so a check could pass against the
packages of the branch the checkout left. Every script that moves a run's
checkout to another branch therefore runs `deps.mjs` after the move, and the
stage rules tell each session to run it after its own switch, merge or pull.
A failed npm command does not stop such a script, or no stage could start on a
branch that needs repair. The script removes `node_modules`, puts the failure
in its note and goes on. An install that leaves a path in `git status` still
stops it.

### Run artifacts

Archon writes each run's artifacts to
`~/.archon/workspaces/<owner>/<project>/artifacts/runs/<run id>/` and never
removes them. Beside the worktree cleanup, the `prune` node removes every such
folder, in every project whichever checkout the binding starts in, when
nothing in it has been written to for 3 days and `archon workflow get <run id>`
says the run is `completed`, `failed` or `cancelled`. A folder whose run
Archon has no record of goes the same way. A `running`, `pending` or `paused`
run's folder stays, listed under `kept`, and so does a finished run's that a
live run adopted (`--adopt` reads it in place) or is a child of. A folder
whose status Archon cannot give, or gives as anything else, stays too, listed
under `unknown`. Neither is a failure. A failed run can still be resumed or
adopted later, and one resumed or first adopted after its folder went finds
its artifacts gone.

The delete never follows a link. Each project's `source` folder is a junction
to the live repository, and a recursive delete through it would empty the
repository, so the walk unlinks every junction or symlink it meets inside a
run folder and never enters it. Only a path of exactly that shape, whose real
path is the path itself, is deleted, so a run folder reached through a
junction is never touched.

To see which folders would go and how many bytes they hold, without removing
any:

```bash
node ~/.archon/workflows/dod-guard/archon-worktree-cleanup/scripts/prune.mjs run --dry-run=true
```

### Git safe.directory entries

On Windows, Archon 0.16 adds every new run worktree to the global
`safe.directory` list before `git worktree add`. Archon is meant to skip
that write when the current user owns the folder, but it compares the owner
with `process.geteuid()`, which Windows does not have, so it always writes
the entry. Nothing removes the entry when the worktree goes away.
`~/.gitconfig` therefore grows by one entry per worktree, and Archon rewrites
the whole file every time it adds one. On 2026-12-04 the file held 1,640
entries, all but 8 of them for folders that were gone, and a cleanup run
failed with `unable to access '.../.gitconfig': Permission denied` because
its git read the file while Archon was rewriting it.

The `safe-directories` node runs after the worktree cleanup and the
`launch-failed` node, whatever their outcome. It removes every entry that names a folder under
`~/.archon/workspaces/<owner>/<project>/worktrees/` that no longer exists. It
removes them all with one `git config --global --unset-all safe.directory`
call, whose pattern names each stale entry exactly, because every config
write rewrites the whole file and so can collide with Archon's own writes.
That one call is enough unless the stale entries are too many for a single
Windows command line, and then the node splits them over a few calls. When
git reports that the file is locked, the node waits a second and tries again,
up to five times. An entry whose folder still exists stays, and so does every
entry outside Archon's worktrees, such as a project's `source` junction. Git
needs none of these entries, because it already trusts a folder that the
current user owns. The run fails only when the node cannot read or write the
file, or when the list afterwards still holds an entry the node should have
removed or lacks one it should have kept.

To count the entries that would go, without removing any:

```bash
node ~/.archon/workflows/dod-guard/archon-worktree-cleanup/scripts/safedirs.mjs run --dry-run=true
```

The `report` node returns the four reports as the run's result: `worktrees`
from the cleanup, `launchFailed` from the `launch-failed` node, `runs` from the
prune, and `safeDirectories` from the safe.directory prune. A node that stopped
before it saved its report is null there.

```bash
archon workflow test worktree-cleanup
```

On a branch, use `pack-check.mjs fixtures --only=worktree-cleanup` (see
"Checking a branch" above).

## daily-review

Once a day, from a timer binding on this repository's checkout, it reviews
the last 24 hours of Archon work:

```bash
archon workflow run daily-review
archon workflow run daily-review --input pick_only=true
```

`collect` reads every run of the window, every failed run nothing has picked
up, every parked issue on the repositories the bindings serve, and every
binding, into `daily-review/digest.json` in the run's artifacts. Each
workflow and binding's row, and the digest as a whole for every fire a
binding started, gives the GitHub requests the runs' scripts counted
(`githubReads`): over the window and in its busiest hour, against the
5,000 an hour GitHub allows (see "What a fire reads from GitHub"). With
`pick_only=true` the run stops there. One fresh session on the strong tier
reads the digest and `archon-daily-review/policy.md`, finds why runs failed
and why issues are parked, and writes `decisions.json`. It writes nothing
itself.

`apply` checks each action against live state just before its write, and at
most `limit` (10 by default) of them write:

- **unpark** releases a park when a pull request it waits on merged, an issue
  it waits on closed, the owner replied after the park with an answer, or
  the run that parked it failed for a provider or network reason. An issue
  with two parks is left alone, since unparking deletes both.
- **abandon** marks a failed run cancelled when a later run finished its
  work, its issue closed, its binding was deleted or its workflow is gone,
  and its worktree loses nothing by the worktree cleanup's checks. A run its
  binding started that failed before it picked an issue holds no work, so
  any later completed run of that binding finished it, even one that found
  nothing to do. So does a queue run that moved every issue it took on and
  then failed at its next pick: nothing it holds is left to resume. A queue
  run that failed after its pick, on an issue that still held work, is listed
  with the issue it picked, and only a later run that worked that issue
  finishes it. A manual run with no issue is finished only by a later run of
  the same workflow on the same repository.
- **file** opens a Backlog issue for a workflow or repository defect, on a
  repository a binding serves or this pack's own. A key it filed before is
  never filed again.

A wrong action, such as one that names a run or a park the digest does not
list, is refused with its reason, and the other actions are still made. A
run is known by the digest's lists, whatever its id looks like. Only a file
the session got wrong as a whole, such as one with no summary or a finding
with an empty field, writes nothing.

Everything else is reported: binding changes (interval, capacity, overlap)
as findings with the numbers behind them, and every park that waits on the
owner with the question, a recommended answer and why. It never answers a
question, resumes a run or edits a binding. `report` returns all of it as the
run's result.

A queue tick that gave up for its worktree (the sentence "This tick's worktree
could not be built" in its report) is counted as completed, and in the
workflow's `setupSkips`, apart from the budget, memory, slow and offline skips. It is
not in the failed runs, so it is neither listed for the session nor offered for
abandon. The fixtures of each queue's tick cover it (`gave-up-timeout` and
`gave-up-submodule`), and `setup-skips.test.mjs` covers the count.

```bash
archon workflow test daily-review
```

On a branch, use `pack-check.mjs fixtures --only=daily-review` (see
"Checking a branch" above).

## quick-pbi

Takes one request from idea to an implementation-ready PBI in Todo, with the
person who started the run on hand to answer questions, and hands it to the
pbi queues:

```bash
archon workflow run quick-pbi --branch quick-pbi/run "<request>"
```

It is the Archon form of dod-guard's quick-pbi skill, with three differences.
An interview runs first. The whole request is one PBI, never split: where the
skill captures with add-backlog-idea and delivers each issue it files in
turn, this run files exactly one issue with a script. And the run ends at
Todo: the build and merge queues deliver the issue unattended, in Project
order with the rest.

An interview session follows the interview skill and writes the request as
one PBI with a behavioral contract. Each requirement `R-n` is one observable
behavior stated with SHALL or MUST, with at least one named GIVEN / WHEN /
THEN scenario, and each acceptance criterion `AC-n` cites the requirements it
proves. That is OpenSpec's requirement form, kept in the GitHub issue instead
of a `specs/` folder in the repository. Because nobody watches the delivery,
the interview also settles how each requirement is proven with nobody at a
screen, and what live state the run may touch, such as a running server.

The `file` step creates the issue from that PBI word for word, with the
contract under `## Context`, adds it to the linked Project and sets it to
Backlog, reading the Status back. It records the issue before anything else,
so a resumed run never files a second one. refine-backlog-item then turns the
issue into an implementation-ready PBI in Todo, without splitting it.

Questions come in rounds. A stage that needs answers returns them, and the run
pauses on one attention item. Reply in the format the questions end with, such
as `1A, 2C`, and a fresh session picks up the answer. The interview gets at
most two rounds and refinement one. On the final pass the run asks no
questions. It records anything still open as an assumption, or stops if the
gap is material.

To write the report, the run works out where the queues would put the issue,
using the same classifier and merge-readiness check the queues use. The run
succeeds (`queued`) when the build or merge queue holds the issue. The run
stops early if the interview or refinement is blocked or the filing fails,
and the report says at which step. Refinement also stops when the whole scope
is more than one pull request can deliver. When refinement is blocked, the
run puts a hold on the issue, as the queues do, without asking anyone, and
the queues try the refinement once more. If you rerun with
`--input issue=<number>` and refinement then moves the issue to Todo, the run
removes that hold so the build queue can take the issue. When refinement
finds the issue already done, a duplicate or obsolete, it asks you in its
round, and on your yes closes the issue as not planned. The run then ends
`closed`, with what refinement found.

In a repository whose refine queue runs the spec flow, this run does not
refine the issue. Preflight reads the repository's Archon trigger binding for
the refine queue, and a binding that sets the input `flow=spec` marks a spec
repository. If the run refined such an issue here, the issue would get step
plans, and an issue with step plans takes the plan build, which skips the
spec flow's checks, including the render gate. So the run files the issue in
Backlog, or leaves a given Backlog issue there, and succeeds (`queued`) when
the refine queue holds it. The refine queue then writes the spec and asks you
any design questions it leaves open.

To refine an issue that is already on the linked Project, name it. The run
skips the interview and filing. An issue in Backlog, or with no Status, is
refined with you on hand; for one in Todo or later the report only reads back
which queue holds it:

```bash
archon workflow run quick-pbi --branch quick-pbi/run --input issue=<number>
```

| Workflow | One run of it is |
| --- | --- |
| `quick-pbi` | preflight, the interview loop, filing, the refinement loop, the report |
| `quick-pbi-interview` | one interview pass and, when it asks, its round of questions |
| `quick-pbi-refine` | one refinement pass and, when it asks, its round of questions |

The fixtures in `archon-quick-pbi/fixtures/` dry-run a settled cycle, a round
of questions, a failed filing, a parked refinement, a given issue in Todo, a
given issue in Backlog, a refinement that closed its issue, and a given
Backlog issue in a spec repository, which is left to the refine queue:

```bash
archon workflow test quick-pbi
```

On a branch, use `pack-check.mjs fixtures --only=quick-pbi` (see "Checking a
branch" above).

The simulator runs one pass of each loop even when a stubbed question is
answered, so a question shows in a fixture only as the pause.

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

These three change the repository and end with a draft pull request
(`--input open_pr=false` stops at the commits):

```bash
archon workflow run doc-reconcile --branch docs/reconcile
archon workflow run clean-house --branch chore/clean-house
archon workflow run skill-debug --branch fix/skill-debug-<name> --input skill=<name>
```

- doc-reconcile judges each candidate pair of documentation claims in a fresh
  session and edits only where `git log -L` dates the two sides decisively.
- clean-house surveys duplicate and obsolete implementations read-only, offers
  each Strong or Fair pair on a form, and deletes only what the maintainer
  picks, in one revertible commit.
- skill-debug scores a skill's recent runs from the session transcripts and
  turns each finding the maintainer accepts into one verified edit.

After every session that edits, a script compares what it changed with the
plan or the approval, and an edit outside them is undone.

skill-debug's contrastive mode changes nothing and has no dod-guard skill
behind it. It compares two past runs of one stage of a workflow, named by
the node id Archon records:

```bash
archon workflow run skill-debug --input stage=refine-spec
```

A script reads archon.db read-only and takes the newest clean run (it
declared advanced and the stage never ran again on its issue) and the newest
rework run (the stage ran again on the same issue afterwards), with each
one's model, cost, tokens and turns. It pulls both transcripts as numbered
traces and starts no run. A stage that lacks either kind stops there, and the
message names the missing kind. A read-only session writes one row per
component that differed, saying what changed, what was observed, where in
which run, and a verdict of helped, hurt, no observed effect or confounded,
plus at most one lesson with a cue, a change and its component, the rows
behind it and a confidence. A script rejects the whole comparison for a row
or lesson that breaks this format, and names each problem. It writes no
lesson whose rows are all confounded. The report is the run's output and
`contrast.md` in its artifacts. A lesson is never turned into an edit; the
maintainer makes any change by hand. `archon workflow test skill-debug`
(on a branch, `pack-check.mjs fixtures --only=skill-debug`) dry-runs the
scoring mode and shows that without a stage no node of the contrastive mode
runs.

## skill-migrate

```bash
archon workflow run skill-migrate --branch migrate/<name> --input target=<repo-relative path>
```

Blind-rewrites one skill, agent definition, CLAUDE.md, memory file or instinct
file for newer models. A maintainer picks the scaffolding to cut on a form. The
writer never sees the target, and a script rejects writer input that repeats
the original's wording. The target is restored byte for byte. Nothing is
committed, and the draft and its report stay in the run's artifacts.

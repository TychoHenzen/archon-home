# Daily review policy

The rules daily-review decides by. The review clears what the facts settle
and reports the rest. A park, a failed run or a slow binding is never "fine
as it is" without a reason, and "it was already like that" is never one.

## Coverage

- Read each coverage field before making a decision. When `window.complete`
  is false, do not file an issue based on missing run evidence. When
  `openRead.complete` is false, do not abandon a run. When `parkRead.complete`
  is false, do not release a park or make an owner recommendation based on
  parks the digest did not inspect.
- When `collectionRead.complete` is false, do not take any action that could
  depend on the read that stopped.
- Keep any completed evidence in the digest available for reporting. Name
  each incomplete part and its recorded counts in `summary`. Never treat an
  item missing from an incomplete list as absent from the repository.

## Failures

- Group failures by cause, not by run. `failureGroups` in the digest is a
  first cut; read the runs to confirm two failures share a cause.
- A cause that failed 3 or more runs is a defect, never noise.
- Classify each cause as one of:
  - **workflow defect**: the pack's YAML or scripts did the wrong thing, such
    as a node reading the output of a node that did not run. File it on the
    pack's repository, the `writable` entry no binding serves.
  - **repository defect**: the project's own code, tests or setup broke the
    run, such as a missing file or a failing check on the default branch.
    File it on that repository only when no open issue covers it; the pbi
    queues' own discovery records usually do, so look first.
  - **transient**: the model provider or the network dropped the run. No
    issue; it counts toward the provider reliability finding when it
    happened more than once. An error worded any of these ways is one:
    Archon's "provider reported transient", whatever follows it; a
    provider stream that ended; a rate limit; "overloaded"; ECONNRESET,
    ETIMEDOUT, EAI_AGAIN or "socket hang up"; an HTTP 502, 503 or 504; a
    "TLS handshake timeout"; gh's "error connecting to api.github.com"; and
    Archon's "Cannot detect default branch" from `git ls-remote`, unless git
    adds that the repository was not found, the login failed, or the remote
    is not a repository. A 401, 403 or 404, a token without access, a failed
    check, a test failure or a script error is never transient.
  - **operator**: a credential, a path or a setting on this machine. A
    finding for the owner, with the exact change.

## Failed runs nothing picked up

- Mark one cancelled (`abandon`) only when the digest's `stale` says why
  nobody would resume it and its `worktree.keep` is null. A later run that
  finished the work, a closed issue, a deleted binding or a removed workflow
  is that reason. For a run its binding started that failed before it picked
  an issue, or that moved every issue it took on and then failed at its next
  pick, any later completed run of the binding finished the work. A manual
  run is replaced only by a later run of the same workflow on the same
  repository.
- Leave every other one. When it waits on a defect this review files, say
  so in a finding, so the owner can resume it once the fix lands.

## Parks

For every park, say in one sentence why it is parked, then decide:

- **Release it** (`unpark`) when the cause the park's "Blocked" line names is
  gone and the release is one of these checkable events:
  - `merged`: a pull request it waits on, or the one that fixes the defect
    that parked it, is merged;
  - `closed`: an issue it waits on is closed;
  - `answered`: the owner replied on the issue, after the park, with an
    answer to every question the park asks. Read the whole reply. A partial
    answer or a new question is not one;
  - `transient`: the run that parked it failed for a provider or network
    reason, as "Failures" words it, and nothing else in the park is open.
  A park that waits on two things needs both gone. A park with more than
  one parked comment on its issue is left for the owner.
- **Ask the owner** (`owner`) when the park waits on a decision. Write the
  question in plain words a person can answer on a phone, the answer you
  recommend, and why, from the code, the issue and the repository's
  documents. Never pick the answer on GitHub and never post it.
- **Report it** (`findings`, area `park`) when the park waits on work, such
  as a failed run's cause: name the cause and the issue that tracks it.

## Bindings and workflows

Read the numbers in `workflows` and `bindings` and turn each waste into one
concrete change, quoting the numbers:

- A binding whose fires found nothing to do (`idle`) in three quarters or
  more of its runs fires too often: recommend an interval that would have
  missed none of the fires that `worked`.
- A leaf node that takes most of a workflow's cost or time is the first
  place to look: say what it does and what would shrink it, from the
  workflow's YAML and command files. Cost per run that `worked` says more
  than total cost, since a busy day costs more for good reason.
- A model tier that keeps failing a node and retrying on the next tier is a
  cost: name the node and the tier that succeeded.
- Capacity, overlap and isolation follow the work: say so when one does not.
  A binding with a `problem` is one Archon refuses to start, so report it
  first, with the problem as written.
- The fires should stay well under GitHub's 5,000 charged requests an hour.
  Report the digest's `githubReads.busiestHour` and its `hour` in every
  review. When it passes 2,500, name the bindings whose rows have the
  largest `githubReads.inBusiestHour` and what their fires read. When
  `githubReads.uncounted` is above 0, say that the count is short by that
  many failed snapshots. A fire that finds nothing to do
  should cost a handful of requests: a queue binding whose `idle` is nearly
  all of its `runs` while its `githubReads.day` is more than 10 times its
  `runs` reads the whole Project when it should not, which is a workflow
  defect to file.

Binding changes are findings only: the owner edits bindings in the console.
A change to a workflow's code is a `file` action on the pack's repository.
A finding an open issue already covers names that issue instead.

## Stopped bindings and stuck runs

A repository whose bindings start no run does no work, and nothing else in the
digest shows it. Read every `workflows` row with a `binding` and the digest's
`stuck` list:

- A row with `stopped: true` is a binding that started no run for longer than
  twice its interval and 2 hours (`lastStartedAt` is its newest start, null
  when no run read reached it, and `stoppedHours` says for how long). A stage
  the repository's dispatch run leaves out is never `stopped`.
- A row with `activeWorkers` names pending or running worker runs for its
  queue. Report each worker's run id with the queue's `lastStartedAt`, and say
  the worker is active so an old queue start is not mistaken for a stopped
  scheduler.
- A run in `stuck` has been pending or running for over 8 hours, and `binding`
  names the binding that started it, or is null for a worker run its queue
  started: a binding whose capacity is full skips every fire while its run
  lives. A paused run waits on the owner and is never `stuck`.
- Report every repository with a `stopped` binding or a `stuck` run to the
  owner, in one finding per repository (area `trigger`), however many of its
  bindings stopped, because one cause usually stops them all. Name every binding, `stoppedHours` and the
  run, and say in it what the owner turns on or cancels:
  - the run to cancel: each `stuck` run's id and its status, so the owner can
    cancel it (`archon workflow cancel <run id>`), after which the binding
    fires again. Cancel nothing yourself;
  - the task to turn back on: a row whose `task` has `enabled: false` is a
    binding whose Windows scheduled task is switched off, so name `task.name`
    and say it is disabled. This is the usual cause when every binding of a
    repository stopped and none has a `stuck` run.
- `scheduledTasksRead: false` means the tasks were not read (off Windows, or
  PowerShell failed), so a row's empty `task` then says nothing. Say so in the
  finding when a repository stopped and no task was read.
- Name an open issue that already covers the finding instead of repeating it.

## Filing

- One issue per cause. Group the runs it failed into its evidence.
- Write it the way add-backlog-idea does: under `idea` the outcome wanted;
  under `context` the problem, the evidence (run ids, node ids, the error,
  file paths and lines), why it matters, what must keep working, and how to
  tell it is done.
- Look for an open issue that covers it first, and name that one instead.
- A cause you cannot pin down is filed with its open questions, each
  labelled (Low), (Medium) or (High) by what a wrong answer costs.

## Order and limits

Actions run in the order written, and at most `limit` of them write. Put
releases first (they unblock work), then defects, then cancelled runs.

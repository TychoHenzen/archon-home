// What a root that the classifier holds without a park waits for, and whether
// a root that waits for other issues can still move.

export const stateOf = (issue) => String(issue?.state ?? "").toLowerCase();
const BLOCKED = /^issue #\d+ is blocked by ([\w.-]+\/[\w.-]+)#(\d+)$/u;
const SUPERSEDED = /^issue #\d+ is superseded by #(\d+)$/u;

function blockedWait([, name, number], repository) {
  const here = name.toLowerCase() === String(repository ?? "").toLowerCase();
  return { ref: here ? `#${number}` : `${name}#${number}`, number: here ? Number(number) : null };
}

function replacementWait([, number], issues) {
  const closed = stateOf(issues.get(Number(number))) === "closed";
  return closed ? { closed: true } : { ref: `#${number}`, number: Number(number) };
}

// What one of the classifier's reasons waits for: an issue to close, a
// replacement that has closed, or null for a hold that no other issue's close
// lifts.
function waitOn(reason, { repository, issues }) {
  const blocked = BLOCKED.exec(reason);
  if (blocked) {
    return blockedWait(blocked, repository);
  }
  const superseded = SUPERSEDED.exec(reason);
  return superseded ? replacementWait(superseded, issues) : null;
}

// What a held root with no park waits for, read from the classifier's
// reasons: each issue that blocks it, and each open issue that replaces it,
// with its number when it belongs to this repository. `closed` counts the
// replacements already closed. Returns null when any reason is a hold that
// no other issue's close lifts. Until 2026-12-05 the ledger called every such
// root stuck, so a chain of blocked issues behind one running root read as
// 32 stuck issues on write-off.
// ASSUMPTION: the classifier names only open blockers, as awaitedBy in
// queue.mjs reads them.
export function waitsOf(reasons, context) {
  if (reasons.length === 0) {
    return null;
  }
  const waits = reasons.map((reason) => waitOn(reason, context));
  if (waits.includes(null)) {
    return null;
  }
  const on = waits.filter((wait) => !wait.closed);
  return { on, closed: waits.length - on.length };
}

// A held root that carries no park. One that only waits for other issues to
// close is queued; settleWaits then marks it stuck when those cannot close.
// A root whose single replacement is closed is closed by the merge queue's
// next closure plan, as CardCleaner #508 was six minutes after #550 merged.
// dod-guard's closure plan closes no root that several replacements name
// (TychoHenzen/dod-guard#1368); the queues send a root refine-spec split back
// to it (epic.mjs), so one held here was split some other way.
export function heldWithoutPark(group, context) {
  const waits = waitsOf(group.reasons, context);
  if (waits === null) {
    return { state: "stuck", queue: null, detail: `held, and no queue will take it: ${group.reasons.join("; ")}` };
  }
  if (waits.on.length > 0) {
    const awaits = waits.on.map(({ number }) => number).filter(Number.isInteger);
    return { state: "queued", queue: null, detail: `waits for ${waits.on.map(({ ref }) => ref).join(", ")} to close`, awaits };
  }
  if (waits.closed === 1) {
    return { state: "queued", queue: null, detail: "the issue that replaced it is closed, so the merge queue's next closure plan closes it" };
  }
  return {
    state: "stuck",
    queue: null,
    detail:
      `the ${waits.closed} issues that replaced it are all closed, and dod-guard's closure plan closes no issue that ` +
      "several replacements name, so close it by hand",
  };
}

const awaiting = (row) => row.awaits?.length > 0;

// Whether an issue can close, given the waiting roots already known to move.
// ASSUMPTION: an awaited issue that is no root here (a sub-issue, or an issue
// of another repository) moves on its own; the ledger has no row to judge it.
function canClose(states, moving) {
  return (number) => {
    const row = states.get(number);
    if (row === undefined) {
      return true;
    }
    return awaiting(row) ? moving.has(number) : row.state !== "stuck";
  };
}

// The waiting roots whose every wait can close, settled from the roots that
// move upward until no more are found to move.
function movingAmong(waiting, moves, moving) {
  let grew = true;
  while (grew) {
    grew = false;
    for (const [issue, row] of waiting) {
      if (!moving.has(issue) && row.awaits.every(moves)) {
        moving.add(issue);
        grew = true;
      }
    }
  }
}

// A root that waits for other issues moves only once every one of them can
// close. It is stuck when one of them is stuck, or when the waits go round in
// a circle, since then none of them ever closes.
export function settleWaits(states) {
  const waiting = [...states].filter(([, row]) => awaiting(row));
  const moving = new Set();
  const moves = canClose(states, moving);
  movingAmong(waiting, moves, moving);
  for (const [issue, row] of waiting) {
    if (!moving.has(issue)) {
      const stalled = row.awaits.filter((number) => !moves(number)).map((number) => `#${number}`);
      const detail = `${row.detail}, and ${stalled.join(", ")} cannot close: stuck, or waiting in a circle`;
      states.set(issue, { ...row, state: "stuck", detail });
    }
  }
}

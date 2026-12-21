// Whether a root that waits for other issues can still move.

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
